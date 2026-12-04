// The release.mjs subcommands. Everything that touches the outside world comes in through `io`:
//   run(cmd, args, { timeoutMs })  see release-core.mjs
//   readFile(name), writeFile(name, text)  paths relative to the repository root
//   lock() => release function; throws Failure (exit 5) when another run holds the lock
//   checkpoint()  resolves, or rejects if the run was interrupted
//   today() => "YYYY-MM-DD"
//   http(url) => { status, contentType } or { error }  (a HEAD request)
//   out(line), err(line)
import {
  ChangelogError,
  findSection,
  isVersion,
  lint,
  nextVersion,
  rollUnreleased,
  unreleasedBody,
} from "./changelog.mjs";
import { Failure } from "./failure.mjs";
import { ListingError, checkMediaResponse, listingMedia, registryRecord } from "./registry-listing.mjs";
import {
  LookupError,
  matchPrs,
  ok,
  parseRepo,
  reconcileTag,
  redact,
  remoteBranchSha,
  remoteTagState,
  writeVersion,
} from "./release-core.mjs";

export const USAGE =
  "usage: release.mjs notes <vX.Y.Z> | lint | prepare <patch|minor|major|X.Y.Z> | tag <X.Y.Z> [--commit <sha>] | registry <sha>";

const NETWORK_TIMEOUT_MS = 60_000;
const LOCAL_TIMEOUT_MS = 15_000;
const NETWORK_GIT = new Set(["fetch", "ls-remote", "push"]);
// Fully qualified, so a local branch or tag named origin/main cannot take its place.
const MAIN_REF = "refs/remotes/origin/main";

const describe = (result) => {
  if (result.timedOut) return "timed out";
  if (result.enoent) return "command not found";
  return result.stderr?.trim().replace(/\s*\n\s*/g, " ") || `exit ${result.code}`;
};

function tools(io) {
  const run = (cmd, args) =>
    io.run(cmd, args, {
      timeoutMs: cmd === "gh" || NETWORK_GIT.has(args[0]) ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
    });

  /** Runs git, failing on anything but success, and returns trimmed stdout. */
  const git = (args) => {
    const result = run("git", args);
    if (!ok(result)) throw new Failure(`git ${args[0]} failed: ${describe(result)}`);
    return result.stdout.trim();
  };

  /** The sha a ref resolves to, or null when it does not exist. */
  const localRef = (ref) => {
    const result = run("git", ["rev-parse", "-q", "--verify", ref]);
    if (ok(result)) return result.stdout.trim();
    if (result.code === 1 && !result.timedOut) return null;
    throw new Failure(`git rev-parse failed: ${describe(result)}`);
  };

  /** The repository origin fetches from. With `forPush`, origin must also push to it. */
  const repository = ({ forPush = false } = {}) => {
    const url = git(["remote", "get-url", "origin"]);
    const repo = parseRepo(url);
    // The URL is not printed: it can carry a credential in any part of it.
    if (!repo) throw new Failure("cannot parse origin URL (not an https or ssh URL of a GitHub repository)");
    const slug = `${repo.owner}/${repo.repo}`;
    if (forPush) {
      // `git push` uses remote.origin.pushurl, which can differ from the URL everything else reads,
      // and it writes to every push URL, so all of them must name this repository.
      const same = (a, b) => a.toLowerCase() === b.toLowerCase();
      for (const pushUrl of git(["remote", "get-url", "--push", "--all", "origin"]).split("\n")) {
        const target = parseRepo(pushUrl);
        if (target && same(target.owner, repo.owner) && same(target.repo, repo.repo)) continue;
        // The URL itself is not printed: it can carry credentials of any shape.
        const where = target ? `${target.owner}/${target.repo}` : "a destination that is not a GitHub repository";
        throw new Failure(`origin pushes to ${where}, not to ${slug}`);
      }
    }
    return { ...repo, slug, url: `https://github.com/${slug}` };
  };

  const fetchMain = () => {
    // Into the tracking ref itself, which a single-branch clone would not update, so MAIN_REF is current.
    const result = run("git", ["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    if (!ok(result)) throw new Failure(`fetch failed: ${describe(result)}`);
  };

  const lookup = (what, query) => {
    try {
      return query();
    } catch (error) {
      if (!(error instanceof LookupError)) throw error;
      throw new Failure(`${what} lookup failed: ${describe(error.result)}`);
    }
  };

  /** The parsed pull request list, or null when gh could not provide one. */
  const listPrs = (args) => {
    const result = run("gh", ["pr", "list", ...args]);
    if (!ok(result)) return null;
    try {
      const list = JSON.parse(result.stdout);
      return Array.isArray(list) ? list : null;
    } catch {
      return null;
    }
  };

  return { run, git, localRef, repository, fetchMain, lookup, listPrs };
}

async function withLock(io, action) {
  const release = io.lock();
  try {
    return await action();
  } finally {
    release();
  }
}

function readRequired(io, name) {
  try {
    return io.readFile(name);
  } catch (error) {
    if (error.code === "ENOENT") throw new Failure(`${name} not found`);
    throw error;
  }
}

function checkChangelog(text) {
  const [problem] = lint(text);
  if (problem) throw new Failure(`CHANGELOG.md: ${problem}`);
}

function parseJson(text, name) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Failure(`${name} is not valid JSON: ${error.message}`);
  }
}

function notes(args, io) {
  const [tag = ""] = args;
  const version = tag.slice(1);
  if (!tag.startsWith("v") || !isVersion(version)) throw new Failure(`bad tag ${tag}`);
  io.out(findSection(readRequired(io, "CHANGELOG.md"), version).body);
  return 0;
}

function lintCommand(_args, io) {
  const problems = lint(readRequired(io, "CHANGELOG.md"));
  for (const problem of problems) io.err(`release: CHANGELOG.md: ${problem}`);
  return problems.length > 0 ? 1 : 0;
}

async function prepare(args, io) {
  if (args.length !== 1) throw new Failure(USAGE);
  const [bump] = args;
  const { run, git, localRef, repository, fetchMain, lookup, listPrs } = tools(io);

  return withLock(io, async () => {
    // Preconditions. Nothing is changed until all of them hold.
    const repo = repository({ forPush: true });
    if (git(["status", "--porcelain"]) !== "") throw new Failure("working tree is not clean");
    const current = git(["branch", "--show-current"]);
    if (current !== "main") {
      throw new Failure(`run prepare on main (current: ${current || "detached HEAD"})`);
    }
    fetchMain();
    if (git(["rev-parse", "HEAD"]) !== git(["rev-parse", MAIN_REF])) {
      throw new Failure("main is not equal to origin/main; run git pull --ff-only");
    }

    const packageText = readRequired(io, "package.json");
    const version = nextVersion(parseJson(packageText, "package.json").version, bump);
    const tag = `v${version}`;
    const branch = `release/${tag}`;

    const localTag = localRef(`refs/tags/${tag}`);
    if (localTag !== null || lookup("tag", () => remoteTagState(run, tag)).present) {
      throw new Failure(`tag ${tag} already exists`);
    }
    const localBranch = localRef(`refs/heads/${branch}`);
    if (localBranch !== null || lookup("branch", () => remoteBranchSha(run, branch)) !== null) {
      throw new Failure(`branch ${branch} already exists`);
    }

    const changelog = readRequired(io, "CHANGELOG.md");
    checkChangelog(changelog);
    if (unreleasedBody(changelog) === "") {
      throw new Failure("add entries under ## [Unreleased] first");
    }

    const lockText = readRequired(io, "package-lock.json");
    let files;
    try {
      files = {
        "package.json": writeVersion(packageText, version, "package"),
        "package-lock.json": writeVersion(lockText, version, "lock"),
        "CHANGELOG.md": rollUnreleased(changelog, version, io.today(), repo.url),
      };
    } catch (error) {
      throw new Failure(error.message);
    }
    const names = Object.keys(files);
    const body = `${findSection(files["CHANGELOG.md"], version).body}\n\nAfter merge: npm run release:tag -- ${version}`;

    // Mutations.
    const done = [];
    let committed = false;
    let commit = null;
    await io.checkpoint();
    git(["switch", "-c", branch]);
    done.push(`created branch ${branch}`);
    try {
      await io.checkpoint();
      for (const name of names) io.writeFile(name, files[name]);
      done.push(`wrote ${names.join(", ")}`);

      await io.checkpoint();
      git(["add", ...names]);
      git(["commit", "-m", `Release ${version}`]);
      committed = true;
      done.push(`committed "Release ${version}"`);
      commit = git(["rev-parse", "HEAD"]);

      await io.checkpoint();
      // The empty lease value means the branch must not exist, so another maintainer's branch is never taken over.
      git([
        "push",
        "--no-follow-tags",
        `--force-with-lease=refs/heads/${branch}:`,
        "-u",
        "origin",
        `refs/heads/${branch}:refs/heads/${branch}`,
      ]);
      done.push(`pushed ${branch}`);

      await io.checkpoint();
    } catch (error) {
      const discard = `git switch main && git branch -D ${branch}`;
      const details = [
        `done: ${done.join("; ")}`,
        committed
          ? `undo: ${discard}`
          : `undo: git restore --source=HEAD --staged --worktree -- ${names.join(" ")} && ${discard}`,
      ];
      if (commit !== null) details.push(...remoteUndo(run, branch, commit));
      throw new Failure(error.message, 2, details);
    }

    const compare = `${repo.url}/compare/main...${branch}`;
    const succeed = (url) => {
      io.out(redact(url));
      io.out(`next: npm run release:tag -- ${version}`);
      return 0;
    };

    const created = run("gh", [
      "pr", "create", "--repo", repo.slug, "--base", "main", "--head", branch,
      "--title", `Release ${version}`, "--body", body,
    ]);
    if (ok(created)) return succeed(created.stdout.trim().split("\n").at(-1));

    // gh may have created the pull request before failing, so look for it.
    const list = listPrs([
      "--repo", repo.slug, "--head", branch, "--base", "main", "--state", "open", "-L", "100",
      "--json", "number,url,state,headRefName,headRefOid,headRepositoryOwner,isCrossRepository",
    ]);
    const found =
      list && matchPrs(list, { owner: repo.owner, headRef: branch, headSha: commit, state: "OPEN" });
    if (found?.kind === "one") return succeed(found.pr.url);
    if (found?.kind === "many") {
      throw new Failure(`several open pull requests match ${branch}; see ${compare}`, 4);
    }
    throw new Failure(`PR not created; open ${compare}`, 3, [`gh: ${describe(created)}`]);
  });
}

/** How to remove the pushed release branch, never suggesting an unconditional delete. */
function remoteUndo(run, branch, commit) {
  const ref = `refs/heads/${branch}`;
  const lease = `--force-with-lease=${ref}:${commit}`;
  let sha;
  try {
    sha = remoteBranchSha(run, branch);
  } catch {
    return [
      `push state unknown; check git ls-remote origin ${ref}. Delete only if it equals ${commit}, using ${lease}`,
    ];
  }
  if (sha === null) return [];
  if (sha === commit) return [`undo remote: git push ${lease} origin :${ref}`];
  return [`origin ${branch} is at ${sha}, not this run's ${commit}; leave it`];
}

function parseTagArgs(args) {
  const [version, flag, sha, ...rest] = args;
  const plain = flag === undefined;
  const withCommit = flag === "--commit" && sha !== undefined && rest.length === 0;
  if (version === undefined || !(plain || withCommit)) throw new Failure(USAGE);
  if (!isVersion(version)) throw new Failure(`bad version ${version}`);
  return { version, sha };
}

/** Tags a merged release commit. Reads objects only, so any branch and a dirty tree are fine. */
async function tagCommand(args, io) {
  const { version, sha } = parseTagArgs(args);
  const { run, git, localRef, repository, fetchMain, lookup, listPrs } = tools(io);
  const tag = `v${version}`;
  const ref = `refs/tags/${tag}`;

  return withLock(io, async () => {
    const repo = repository({ forPush: true });
    fetchMain();

    let target;
    if (sha !== undefined) {
      const result = sha.startsWith("-")
        ? null
        : run("git", ["rev-parse", "--verify", `${sha}^{commit}`]);
      if (!result || !ok(result)) throw new Failure(`unknown commit ${sha}`);
      target = result.stdout.trim();
    } else {
      const head = `release/${tag}`;
      const list = listPrs([
        "--repo", repo.slug, "--head", head, "--base", "main", "--state", "merged", "-L", "100",
        "--json", "number,mergeCommit,headRefName,headRepositoryOwner,isCrossRepository,state",
      ]);
      const found = matchPrs(list ?? [], { owner: repo.owner, headRef: head, state: "MERGED" });
      if (found.kind === "many") {
        throw new Failure(`several merged pull requests from ${head}; pass --commit <sha>`, 4);
      }
      target = found.pr?.mergeCommit?.oid;
      if (!target) {
        throw new Failure(`no merged PR from ${head} in ${repo.slug}; pass --commit <sha>`, 6);
      }
    }

    const ancestry = run("git", ["merge-base", "--is-ancestor", target, MAIN_REF]);
    if (!ok(ancestry)) {
      const notOnMain = ancestry.code === 1 && !ancestry.timedOut;
      throw new Failure(notOnMain ? `${target} is not on origin/main` : "ancestry check failed");
    }
    const found = parseJson(git(["show", `${target}:package.json`]), "package.json").version;
    if (found !== version) {
      throw new Failure(`package.json at ${target} is ${found}, not ${version}`);
    }
    const changelog = git(["show", `${target}:CHANGELOG.md`]);
    checkChangelog(changelog);
    findSection(changelog, version);

    const local = localRef(`${ref}^{commit}`);
    const state = lookup("tag", () => remoteTagState(run, tag));
    const remote = state.present ? state.commit : null;
    const elsewhere = (at, where) =>
      new Failure(`${tag} exists at ${at} (${where}), expected ${target}; not changing it`, 7);

    const action = reconcileTag({ local, remote, target });
    if (action === "mismatch") {
      throw remote !== null && remote !== target
        ? elsewhere(remote, "remote")
        : elsewhere(local, "local");
    }
    if (action === "done") {
      const note = local === null ? " (tag exists on origin)" : "";
      io.out(`release: ${tag} already on origin at ${target}${note}`);
      return 0;
    }

    if (action === "create") {
      await io.checkpoint();
      git(["tag", "-a", tag, "-m", tag, target]);
    }

    const retry = `npm run release:tag -- ${version}${sha === undefined ? "" : ` --commit ${target}`}`;
    const unpushed = `push state unknown or failed; rerun ${retry} (it pushes the existing local tag), or delete it with git tag -d ${tag}`;
    try {
      await io.checkpoint();
    } catch (error) {
      throw new Failure(error.message, 2, [unpushed]);
    }
    const pushed = run("git", ["push", "--no-follow-tags", "origin", `${ref}:${ref}`]);
    if (!ok(pushed)) {
      let after = null;
      try {
        after = remoteTagState(run, tag);
      } catch (error) {
        if (!(error instanceof LookupError)) throw error;
      }
      if (!after?.present) throw new Failure(unpushed, 2, [`git push: ${describe(pushed)}`]);
      if (after.commit !== target) throw elsewhere(after.commit, "remote");
    }
    io.out(`${repo.url}/actions/workflows/release.yml`);
    return 0;
  });
}

const REGISTRY_HELP =
  "open a pull request that updates plugins/<owner>/<slug>.json in getpaseo/plugins, or a new submission issue (see https://github.com/getpaseo/plugins#submit-a-plugin)";

/** Prepares the registry record update for a release commit. It changes nothing, submits nothing. */
async function registry(args, io) {
  const [sha, ...rest] = args;
  if (rest.includes("--submit")) {
    throw new Failure("--submit is not available: the registry takes updates by pull request or issue");
  }
  if (sha === undefined || rest.length > 0) throw new Failure(USAGE);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Failure("registry needs a full commit sha");

  const { git, repository, fetchMain, run } = tools(io);
  const repo = repository();
  fetchMain();
  // An annotated tag's own object id passes the other git checks, but is not the commit to pin.
  const peeled = run("git", ["rev-parse", "--verify", `${sha}^{commit}`]);
  if (!ok(peeled)) throw new Failure(`unknown commit ${sha}`);
  if (peeled.stdout.trim() !== sha) {
    throw new Failure(`${sha} is not a commit (a tag object?); use ${peeled.stdout.trim()}`);
  }
  const ancestry = run("git", ["merge-base", "--is-ancestor", sha, MAIN_REF]);
  if (!ok(ancestry)) {
    const notOnMain = ancestry.code === 1 && !ancestry.timedOut;
    throw new Failure(notOnMain ? `${sha} is not on origin/main` : "ancestry check failed");
  }

  let manifest;
  try {
    manifest = JSON.parse(git(["show", `${sha}:paseo-plugin.json`]));
  } catch (error) {
    throw new Failure(`paseo-plugin.json at ${sha}: ${error.message}`);
  }
  let record;
  try {
    const media = listingMedia(manifest, { owner: repo.owner, repo: repo.repo, sha });
    record = registryRecord(manifest, { owner: repo.owner, repo: repo.repo, sha, media });
  } catch (error) {
    if (!(error instanceof ListingError)) throw error;
    throw new Failure(error.message);
  }

  const problems = [];
  for (const url of record.listing.media) {
    const problem = checkMediaResponse(url, await io.http(url));
    if (problem) problems.push(problem);
  }
  if (problems.length > 0) throw new Failure(problems[0], 8, problems.slice(1));

  io.out(JSON.stringify(record, null, 2));
  io.err(`release: submit this listing by hand: ${REGISTRY_HELP}`);
  return 0;
}

const commands = { notes, lint: lintCommand, prepare, tag: tagCommand, registry };

/** Runs one subcommand and returns its exit code. */
export async function main([name = "", ...args], io) {
  try {
    if (!Object.hasOwn(commands, name)) throw new Failure(USAGE);
    return await commands[name](args, io);
  } catch (error) {
    if (!(error instanceof Failure) && !(error instanceof ChangelogError)) throw error;
    io.err(`release: ${redact(error.message)}`);
    for (const line of error.details ?? []) io.err(redact(line));
    return error.exitCode ?? 1;
  }
}
