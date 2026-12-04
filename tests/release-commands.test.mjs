import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Failure } from "../scripts/lib/failure.mjs";
import { acquireLock, createRunner } from "../scripts/lib/node-io.mjs";
import { main } from "../scripts/lib/release-commands.mjs";
import {
  matchPrs,
  parseRepo,
  reconcileTag,
  redact,
  remoteBranchSha,
  remoteTagState,
  writeVersion,
} from "../scripts/lib/release-core.mjs";

// No test here runs git or gh: `run` replays a scripted table.

const HEAD = "a".repeat(40);
const COMMIT = "c".repeat(40);
const TARGET = "d".repeat(40);
const OTHER = "e".repeat(40);
const TAG_OBJECT = "f".repeat(40);

const PACKAGE = '{\n  "name": "x",\n  "version": "0.2.0"\n}\n';
const LOCK =
  '{\n  "name": "x",\n  "version": "0.2.0",\n  "packages": {\n    "": {\n      "version": "0.2.0"\n    }\n  }\n}\n';
const CHANGELOG = `# Changelog

## [Unreleased]

- a new thing

## [0.2.0] - 2026-11-28

- old

[Unreleased]: https://github.com/o/r/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/o/r/releases/tag/v0.2.0
`;
const RELEASED_MANIFEST = {
  id: "my-plugin",
  media: ["assets/screenshots/a.png", "assets/screenshots/b.png"],
};
const RELEASED = `## [Unreleased]\n\n## [0.3.0] - 2026-12-01\n\n- a new thing\n`;

const success = (stdout = "") => ({ code: 0, stdout, stderr: "", timedOut: false, enoent: false });
const failure = (code = 1, stderr = "") => ({ ...success(), code, stderr });
const timeout = () => ({ ...failure(1), timedOut: true });
const missing = () => ({ ...failure(1), enoent: true });
const refs = (...rows) => success(rows.map(([sha, ref]) => `${sha}\t${ref}\n`).join(""));

const pr = (overrides = {}) => ({
  number: 7,
  url: "https://github.com/o/r/pull/7",
  state: "OPEN",
  headRefName: "release/v0.3.0",
  headRefOid: COMMIT,
  headRepositoryOwner: { login: "o" },
  isCrossRepository: false,
  mergeCommit: { oid: TARGET },
  ...overrides,
});

/**
 * A fake io. `script` is a list of [command prefix, result | result[] | function] checked before
 * the happy-path defaults; a list is consumed one call at a time, repeating its last entry.
 */
function fakeIo({ script = [], files = {}, lockError, interruptAt, http } = {}) {
  const state = { branch: "main", head: HEAD };
  const log = [];
  const calls = [];
  const out = [];
  const err = [];
  const fetched = [];
  const disk = {
    "package.json": PACKAGE,
    "package-lock.json": LOCK,
    "CHANGELOG.md": CHANGELOG,
    ...files,
  };
  const defaults = [
    ["git remote get-url origin", () => success("https://github.com/o/r.git\n")],
    ["git remote get-url --push --all origin", () => success("https://github.com/o/r.git\n")],
    ["git status --porcelain", () => success()],
    ["git branch --show-current", () => success(`${state.branch}\n`)],
    ["git fetch", () => success()],
    ["git rev-parse HEAD", () => success(`${state.head}\n`)],
    ["git rev-parse refs/remotes/origin/main", () => success(`${HEAD}\n`)],
    ["git rev-parse -q --verify", () => failure(1)],
    [`git rev-parse --verify ${COMMIT}^{commit}`, () => success(`${COMMIT}\n`)],
    ["git rev-parse --verify", () => success(`${TARGET}\n`)],
    ["git ls-remote", () => success()],
    ["git switch -c", (args) => ((state.branch = args[2]), success())],
    ["git add", () => success()],
    ["git commit", () => ((state.head = COMMIT), success())],
    ["git push", () => success()],
    ["git tag", () => success()],
    ["git merge-base", () => success()],
    [`git show ${TARGET}:package.json`, () => success(PACKAGE.replace("0.2.0", "0.3.0"))],
    [`git show ${TARGET}:CHANGELOG.md`, () => success(CHANGELOG.replace("## [Unreleased]\n\n- a new thing\n", RELEASED))],
    [`git show ${COMMIT}:paseo-plugin.json`, () => success(JSON.stringify(RELEASED_MANIFEST))],
    ["gh pr create", () => success("https://github.com/o/r/pull/7\n")],
    ["gh pr list", () => success(JSON.stringify([pr({ state: "MERGED" })]))],
  ];
  let checkpoints = 0;
  const io = {
    run(cmd, args, options) {
      const line = [cmd, ...args].join(" ");
      log.push(line);
      calls.push({ cmd, args, line, timeoutMs: options.timeoutMs });
      const entry = [...script, ...defaults].find(([prefix]) => line.startsWith(prefix));
      if (!entry) throw new Error(`unscripted command: ${line}`);
      const [, reply] = entry;
      if (typeof reply === "function") return reply(args);
      if (Array.isArray(reply)) return reply.length > 1 ? reply.shift() : reply[0];
      return reply;
    },
    readFile(name) {
      if (disk[name] === undefined) throw Object.assign(new Error(name), { code: "ENOENT" });
      return disk[name];
    },
    writeFile(name, text) {
      log.push(`write ${name}`);
      disk[name] = text;
    },
    lock() {
      if (lockError) throw lockError;
      log.push("lock");
      return () => log.push("unlock");
    },
    async checkpoint() {
      if (++checkpoints === interruptAt) throw new Failure("interrupted by SIGINT");
    },
    today: () => "2026-12-01",
    async http(url) {
      fetched.push(url);
      return http ? http(url) : { status: 200, contentType: "image/png" };
    },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  const mutations = () =>
    log.filter((l) => /^(write |git (switch|add|commit|push|tag)\b|gh pr create)/.test(l));
  return { io, log, calls, out, err, disk, state, mutations, fetched };
}

async function release(argv, options) {
  const fake = fakeIo(options);
  const code = await main(argv, fake.io);
  return { ...fake, code, stdout: fake.out.join("\n"), stderr: fake.err.join("\n") };
}

const PREPARE = ["prepare", "minor"];
const TAG = ["tag", "0.3.0"];
const REF = "refs/tags/v0.3.0";
const BRANCH_REF = "refs/heads/release/v0.3.0";

describe("release-core", () => {
  it("redacts URL credentials and tokens", () => {
    expect(redact("https://x:secret@github.com/o/r")).toBe("https://[redacted]@github.com/o/r");
    expect(redact(`ghp_${"a".repeat(24)} github_pat_${"b".repeat(24)}`)).toBe(
      "[redacted] [redacted]",
    );
  });

  it.each([
    "https://github.com/o/r",
    "https://github.com/o/r.git\n",
    "https://user:token@github.com/o/r.git",
    "git@github.com:o/r.git",
  ])("parses %j", (url) => {
    expect(parseRepo(url)).toEqual({ owner: "o", repo: "r" });
  });

  it.each([
    "https://gitlab.com/o/r",
    "https://github.com.evil.test/o/r",
    "https://github.com/o",
    "https://github.com/o/r/extra",
    "/srv/git/r.git",
  ])("rejects %j", (url) => {
    expect(parseRepo(url)).toBeNull();
  });

  it("peels an annotated remote tag", () => {
    const run = () => refs([TAG_OBJECT, REF], [TARGET, `${REF}^{}`]);
    expect(remoteTagState(run, "v0.3.0")).toEqual({ present: true, commit: TARGET });
    expect(remoteTagState(() => refs([TARGET, REF]), "v0.3.0").commit).toBe(TARGET);
    expect(remoteTagState(() => success(), "v0.3.0")).toEqual({ present: false });
  });

  it.each([failure(128), timeout(), missing()])("throws when a lookup fails", (result) => {
    expect(() => remoteTagState(() => result, "v0.3.0")).toThrow("lookup failed");
    expect(() => remoteBranchSha(() => result, "b")).toThrow("lookup failed");
  });

  it.each([
    [null, null, "create"],
    [TARGET, null, "push"],
    [TARGET, TARGET, "done"],
    [null, TARGET, "done"],
    [OTHER, null, "mismatch"],
    [OTHER, TARGET, "mismatch"],
    [TARGET, OTHER, "mismatch"],
    [null, OTHER, "mismatch"],
  ])("reconciles local %s, remote %s as %s", (local, remote, expected) => {
    expect(reconcileTag({ local, remote, target: TARGET })).toBe(expected);
  });

  it("matches only this repository's pull requests", () => {
    const query = { owner: "o", headRef: "release/v0.3.0", headSha: COMMIT, state: "OPEN" };
    expect(matchPrs([pr()], query).kind).toBe("one");
    expect(matchPrs([pr(), pr({ number: 8 })], query).kind).toBe("many");
    for (const other of [
      { isCrossRepository: true },
      { headRepositoryOwner: { login: "someone" } },
      { headRepositoryOwner: null },
      { headRefName: "release/v0.3.1" },
      { state: "CLOSED" },
      { headRefOid: OTHER },
    ]) {
      expect(matchPrs([pr(other)], query).kind).toBe("none");
    }
  });

  it.each(["package", "lock"])("round-trips the real %s file byte for byte", (kind) => {
    const name = kind === "lock" ? "package-lock.json" : "package.json";
    const text = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    expect(writeVersion(text, JSON.parse(text).version, kind)).toBe(text);
  });

  it("writes both lockfile versions and keeps CRLF", () => {
    const written = JSON.parse(writeVersion(LOCK, "0.3.0", "lock"));
    expect([written.version, written.packages[""].version]).toEqual(["0.3.0", "0.3.0"]);
    const crlf = PACKAGE.replace(/\n/g, "\r\n");
    expect(writeVersion(crlf, "0.2.0", "package")).toBe(crlf);
  });
});

describe("prepare", () => {
  it("runs the exact sequence and opens the pull request", async () => {
    const result = await release(PREPARE);
    expect(result.code).toBe(0);
    expect(result.log.map((line) => line.replace(/ --body [\s\S]*/, ""))).toEqual([
      "lock",
      "git remote get-url origin",
      "git remote get-url --push --all origin",
      "git status --porcelain",
      "git branch --show-current",
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      "git rev-parse HEAD",
      "git rev-parse refs/remotes/origin/main",
      `git rev-parse -q --verify ${REF}`,
      `git ls-remote origin ${REF} ${REF}^{}`,
      `git rev-parse -q --verify ${BRANCH_REF}`,
      `git ls-remote --heads origin ${BRANCH_REF}`,
      "git switch -c release/v0.3.0",
      "write package.json",
      "write package-lock.json",
      "write CHANGELOG.md",
      "git add package.json package-lock.json CHANGELOG.md",
      "git commit -m Release 0.3.0",
      "git rev-parse HEAD",
      `git push --no-follow-tags --force-with-lease=${BRANCH_REF}: -u origin ${BRANCH_REF}:${BRANCH_REF}`,
      "gh pr create --repo o/r --base main --head release/v0.3.0 --title Release 0.3.0",
      "unlock",
    ]);
    expect(result.calls.at(-1).args.at(-1)).toBe(
      "- a new thing\n\nAfter merge: npm run release:tag -- 0.3.0",
    );
    expect(result.disk["CHANGELOG.md"]).toContain(RELEASED);
    expect(JSON.parse(result.disk["package.json"]).version).toBe("0.3.0");
    expect(result.stdout).toBe(
      "https://github.com/o/r/pull/7\nnext: npm run release:tag -- 0.3.0",
    );
  });

  it("uses long timeouts for the network only", async () => {
    const { calls } = await release(PREPARE);
    for (const { cmd, args, timeoutMs } of calls) {
      const network = cmd === "gh" || ["fetch", "ls-remote", "push"].includes(args[0]);
      expect(timeoutMs).toBe(network ? 60_000 : 15_000);
    }
  });

  it.each([
    ["origin unreadable", [["git remote get-url", failure(2, "no remote")]], "no remote"],
    ["origin not on GitHub", [["git remote get-url", success("/srv/r.git")]], "cannot parse origin URL"],
    ["dirty tree", [["git status", success(" M a\n")]], "working tree is not clean"],
    ["status fails", [["git status", failure(128, "boom")]], "git status failed: boom"],
    ["not on main", [["git branch --show-current", success("topic\n")]], "run prepare on main (current: topic)"],
    ["detached", [["git branch --show-current", success()]], "detached HEAD"],
    ["fetch fails", [["git fetch", timeout()]], "fetch failed: timed out"],
    ["behind origin", [["git rev-parse refs/remotes/origin/main", success(OTHER)]], "main is not equal to origin/main"],
    ["local tag", [[`git rev-parse -q --verify ${REF}`, success(OTHER)]], "tag v0.3.0 already exists"],
    ["remote tag", [[`git ls-remote origin ${REF}`, refs([OTHER, REF])]], "tag v0.3.0 already exists"],
    ["tag lookup", [[`git ls-remote origin ${REF}`, failure(128, "denied")]], "tag lookup failed: denied"],
    ["local branch", [[`git rev-parse -q --verify ${BRANCH_REF}`, success(OTHER)]], "branch release/v0.3.0 already exists"],
    ["remote branch", [["git ls-remote --heads", refs([OTHER, BRANCH_REF])]], "branch release/v0.3.0 already exists"],
    ["branch lookup", [["git ls-remote --heads", timeout()]], "branch lookup failed: timed out"],
    ["switch fails", [["git switch", failure(128, "cannot")]], "git switch failed: cannot"],
  ])("exits 1 with nothing changed: %s", async (_name, script, message) => {
    const result = await release(PREPARE, { script });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`release: `);
    expect(result.stderr).toContain(message);
    expect(result.mutations().filter((l) => !l.startsWith("git switch"))).toEqual([]);
    expect(result.log.at(-1)).toBe("unlock");
  });

  it.each([
    ["bad bump", ["prepare", "huge"], {}, "bump must be"],
    ["old version", ["prepare", "0.1.0"], {}, "0.1.0 is not greater than 0.2.0"],
    ["lint problem", PREPARE, { "CHANGELOG.md": "# Changelog\n" }, "CHANGELOG.md: expected exactly one"],
    ["empty Unreleased", PREPARE, { "CHANGELOG.md": CHANGELOG.replace("- a new thing\n", "") }, "add entries under ## [Unreleased] first"],
    ["no changelog", PREPARE, { "CHANGELOG.md": undefined }, "CHANGELOG.md not found"],
    ["lockfile missing packages[\"\"]", PREPARE, { "package-lock.json": '{"version":"0.2.0","packages":{}}' }, 'no packages[""] entry'],
    ["version already in the changelog", ["prepare", "0.2.1"], { "CHANGELOG.md": `${CHANGELOG}\n## [0.2.1] - 2026-11-29\n\n- z\n` }, "already exists"],
  ])("exits 1 before switching: %s", async (_name, argv, files, message) => {
    const result = await release(argv, { files });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.mutations()).toEqual([]);
  });

  it.each([[["prepare"]], [["prepare", "minor", "extra"]]])("shows usage for %j", async (argv) => {
    const result = await release(argv);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("usage: release.mjs");
    expect(result.log).toEqual([]);
  });

  it("refuses a second caller once the first has left main", async () => {
    const first = fakeIo();
    expect(await main(["prepare", "minor"], first.io)).toBe(0);
    first.log.length = 0;
    expect(await main(["prepare", "0.4.0"], first.io)).toBe(1);
    expect(first.err.join()).toContain("run prepare on main (current: release/v0.3.0)");
    expect(first.mutations()).toEqual([]);
  });

  it("runs nothing when the lock is held", async () => {
    const result = await release(PREPARE, { lockError: new Failure("held", 5) });
    expect(result.code).toBe(5);
    expect(result.log).toEqual([]);
  });

  it("redacts credentials in the origin URL", async () => {
    const url = "https://x:ghp_FAKESECRET1234567890abcd@gitlab.com/o/r";
    const result = await release(PREPARE, { script: [["git remote get-url", success(url)]] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("cannot parse origin URL");
    expect(result.stderr).not.toContain("FAKESECRET");
  });

  it("redacts credentials in fetch errors", async () => {
    const script = [["git fetch", failure(128, "fatal: https://tok@github.com/o/r\nmore")]];
    const result = await release(PREPARE, { script });
    expect(result.stderr).not.toContain("tok@");
    expect(result.err).toHaveLength(1);
  });

  it("passes --repo to every gh call", async () => {
    const script = [["gh pr create", failure(1)], ["gh pr list", success("[]")]];
    for (const result of [await release(PREPARE, { script }), await release(TAG)]) {
      const gh = result.calls.filter((c) => c.cmd === "gh");
      expect(gh.length).toBeGreaterThan(0);
      for (const call of gh) expect(call.line).toContain("--repo o/r");
    }
  });

  it.each([
    ["no pull request", success("[]"), 3],
    ["one match", success(JSON.stringify([pr()])), 0],
    ["two matches", success(JSON.stringify([pr(), pr({ number: 8 })])), 4],
    ["a closed one", success(JSON.stringify([pr({ state: "CLOSED" })])), 3],
    ["a cross-repository one", success(JSON.stringify([pr({ isCrossRepository: true })])), 3],
    ["another head commit", success(JSON.stringify([pr({ headRefOid: OTHER })])), 3],
    ["a failed list", failure(1), 3],
    ["unreadable output", success("not json"), 3],
    ["no gh", missing(), 3],
  ])("reconciles a failed create with %s", async (_name, list, expected) => {
    for (const create of [failure(1, "x"), timeout(), missing()]) {
      const result = await release(PREPARE, {
        script: [["gh pr create", create], ["gh pr list", list]],
      });
      expect(result.code).toBe(expected);
      if (expected === 0) expect(result.stdout).toContain("/pull/7");
      if (expected === 3) {
        expect(result.stderr).toContain("https://github.com/o/r/compare/main...release/v0.3.0");
      }
    }
  });

  const RESTORE =
    "undo: git restore --source=HEAD --staged --worktree -- package.json package-lock.json CHANGELOG.md && git switch main && git branch -D release/v0.3.0";
  const DISCARD = "undo: git switch main && git branch -D release/v0.3.0";
  const DELETE = `undo remote: git push --force-with-lease=${BRANCH_REF}:${COMMIT} origin :${BRANCH_REF}`;

  it("prints the restoring undo when the commit fails", async () => {
    const result = await release(PREPARE, { script: [["git commit", failure(1, "hook")]] });
    expect(result.code).toBe(2);
    expect(result.err).toEqual([
      "release: git commit failed: hook",
      "done: created branch release/v0.3.0; wrote package.json, package-lock.json, CHANGELOG.md",
      RESTORE,
    ]);
  });

  /** A push that fails, with origin's branch as `after` when asked again. */
  const failedPush = (push, after) =>
    release(PREPARE, {
      script: [["git push", push], ["git ls-remote --heads", [success(), after]]],
    });

  it.each([
    ["absent", success(), []],
    ["this run's commit", refs([COMMIT, BRANCH_REF]), [DELETE]],
    ["another commit", refs([OTHER, BRANCH_REF]), [`origin release/v0.3.0 is at ${OTHER}, not this run's ${COMMIT}; leave it`]],
    ["unknown", failure(128), [`push state unknown; check git ls-remote origin ${BRANCH_REF}. Delete only if it equals ${COMMIT}, using --force-with-lease=${BRANCH_REF}:${COMMIT}`]],
  ])("reports a failed push when the remote branch is %s", async (_name, after, remote) => {
    for (const push of [failure(1, "non-fast-forward"), timeout()]) {
      const result = await failedPush(push, after);
      expect(result.code).toBe(2);
      expect(result.err.slice(2)).toEqual([DISCARD, ...remote]);
      expect(result.log.some((l) => l.startsWith("gh"))).toBe(false);
    }
  });

  it.each([
    [1, 1, []],
    [2, 2, [RESTORE]],
    [3, 2, [RESTORE]],
    [4, 2, [DISCARD]],
    [5, 2, [DISCARD]],
  ])("stops at checkpoint %i with exit %i and unlocks", async (interruptAt, expected, undo) => {
    const result = await release(PREPARE, { interruptAt });
    expect(result.code).toBe(expected);
    expect(result.err[0]).toBe("release: interrupted by SIGINT");
    expect(result.err.filter((l) => l.startsWith("undo"))).toEqual(undo);
    expect(result.log.at(-1)).toBe("unlock");
    expect(result.log.some((l) => l.startsWith("gh"))).toBe(false);
  });
});

describe("tag", () => {
  const pushLine = `git push --no-follow-tags origin ${REF}:${REF}`;

  it("tags the merged release commit", async () => {
    const result = await release(TAG);
    expect(result.code).toBe(0);
    expect(result.log.map((line) => line.replace(/ -L 100 [\s\S]*/, ""))).toEqual([
      "lock",
      "git remote get-url origin",
      "git remote get-url --push --all origin",
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      "gh pr list --repo o/r --head release/v0.3.0 --base main --state merged",
      `git merge-base --is-ancestor ${TARGET} refs/remotes/origin/main`,
      `git show ${TARGET}:package.json`,
      `git show ${TARGET}:CHANGELOG.md`,
      `git rev-parse -q --verify ${REF}^{commit}`,
      `git ls-remote origin ${REF} ${REF}^{}`,
      `git tag -a v0.3.0 -m v0.3.0 ${TARGET}`,
      pushLine,
      "unlock",
    ]);
    expect(result.stdout).toBe("https://github.com/o/r/actions/workflows/release.yml");
  });

  it("fetches main without --tags", async () => {
    const { calls } = await release(TAG);
    expect(calls.find((c) => c.args[0] === "fetch").args).toEqual(["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  });

  it("uses --commit without asking gh", async () => {
    const result = await release([...TAG, "--commit", "abc123"]);
    expect(result.code).toBe(0);
    expect(result.log).toContain("git rev-parse --verify abc123^{commit}");
    expect(result.log.some((l) => l.startsWith("gh"))).toBe(false);
  });

  it.each(["--all", "nope"])("rejects the unknown commit %s", async (sha) => {
    const script = [["git rev-parse --verify", failure(128)]];
    const result = await release([...TAG, "--commit", sha], { script });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`unknown commit ${sha}`);
  });

  it.each([
    [["tag"]],
    [["tag", "v0.3.0"]],
    [["tag", "0.3.0", "--commit"]],
    [["tag", "0.3.0", "--force"]],
    [["tag", "0.3.0", "--commit", "a", "b"]],
  ])("rejects the arguments %j before locking", async (argv) => {
    const result = await release(argv);
    expect(result.code).toBe(1);
    expect(result.log).toEqual([]);
  });

  it("runs nothing when the lock is held", async () => {
    const result = await release(TAG, { lockError: new Failure("held", 5) });
    expect(result.code).toBe(5);
    expect(result.log).toEqual([]);
  });

  const listed = (...prs) => [["gh pr list", success(JSON.stringify(prs))]];

  it.each([
    ["no merged PR", listed(), 6],
    ["only a cross-repository PR", listed(pr({ state: "MERGED", isCrossRepository: true })), 6],
    ["a PR without a merge commit", listed(pr({ state: "MERGED", mergeCommit: null })), 6],
    ["a failed list", [["gh pr list", failure(1)]], 6],
    ["no gh", [["gh pr list", missing()]], 6],
    ["several PRs", listed(pr({ state: "MERGED" }), pr({ state: "MERGED" })), 4],
    ["a failed fetch", [["git fetch", failure(1)]], 1],
    ["a commit off main", [["git merge-base", failure(1)]], 1],
    ["a failed ancestry check", [["git merge-base", failure(128)]], 1],
    ["another version", [[`git show ${TARGET}:package.json`, success(PACKAGE)]], 1],
    ["no changelog section", [[`git show ${TARGET}:CHANGELOG.md`, success(CHANGELOG)]], 1],
    ["a bad changelog", [[`git show ${TARGET}:CHANGELOG.md`, success("# x\n")]], 1],
    ["a failed tag lookup", [["git ls-remote", failure(128)]], 1],
    ["a failed local lookup", [["git rev-parse -q --verify", failure(128)]], 1],
    ["a failed tag command", [["git tag", failure(128)]], 1],
  ])("stops on %s", async (_name, script, expected) => {
    const result = await release(TAG, { script });
    expect(result.code).toBe(expected);
    expect(result.log).not.toContain(pushLine);
    expect(result.log.at(-1)).toBe("unlock");
  });

  const local = (sha) => [`git rev-parse -q --verify ${REF}`, success(sha)];
  const remote = (sha) => ["git ls-remote", refs([TAG_OBJECT, REF], [sha, `${REF}^{}`])];

  it("pushes an existing local tag", async () => {
    const result = await release(TAG, { script: [local(TARGET)] });
    expect(result.code).toBe(0);
    expect(result.mutations()).toEqual([pushLine]);
  });

  it.each([
    ["with a local tag", [local(TARGET), remote(TARGET)]],
    ["without one", [remote(TARGET)]],
  ])("reports an already pushed tag %s", async (_name, script) => {
    const result = await release(TAG, { script });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`v0.3.0 already on origin at ${TARGET}`);
    expect(result.mutations()).toEqual([]);
  });

  it.each([
    ["local elsewhere, remote at target", [local(OTHER), remote(TARGET)], "local"],
    ["local at target, remote elsewhere", [local(TARGET), remote(OTHER)], "remote"],
    ["local only, elsewhere", [local(OTHER)], "local"],
    ["remote only, elsewhere", [remote(OTHER)], "remote"],
    ["local A, remote B, target A", [local(TARGET), remote(OTHER)], "remote"],
  ])("exits 7 and changes nothing: %s", async (_name, script, where) => {
    const result = await release(TAG, { script });
    expect(result.code).toBe(7);
    expect(result.stderr).toContain(`(${where}), expected ${TARGET}; not changing it`);
    expect(result.mutations()).toEqual([]);
  });

  /** A push that fails, with origin's tag as `after` when asked again. */
  const failedPush = (after, argv = TAG) =>
    release(argv, { script: [["git push", timeout()], ["git ls-remote", [success(), after]]] });

  it("treats a timed-out push that landed as done", async () => {
    expect((await failedPush(refs([TARGET, `${REF}^{}`]))).code).toBe(0);
  });

  it.each([success(), failure(128)])("exits 2 when the push state is not confirmed", async (after) => {
    const result = await failedPush(after);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("rerun npm run release:tag -- 0.3.0 (it pushes");
    expect(result.stderr).toContain("git tag -d v0.3.0");
  });

  it("keeps --commit in the retry advice", async () => {
    const result = await failedPush(success(), [...TAG, "--commit", "abc123"]);
    expect(result.stderr).toContain(`release:tag -- 0.3.0 --commit ${TARGET}`);
  });

  it("exits 7 when the failed push finds the tag elsewhere", async () => {
    expect((await failedPush(refs([OTHER, REF]))).code).toBe(7);
  });

  it.each([
    [1, 1],
    [2, 2],
  ])("stops at checkpoint %i with exit %i without pushing", async (interruptAt, expected) => {
    const result = await release(TAG, { interruptAt });
    expect(result.code).toBe(expected);
    expect(result.log).not.toContain(pushLine);
    expect(result.log.at(-1)).toBe("unlock");
  });
});

describe("node io", () => {
  let dir;
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));
  const lockPath = () => join((dir = mkdtempSync(join(tmpdir(), "release-lock-"))), "x.lock");

  it("holds the lock exclusively until released", () => {
    const path = lockPath();
    const releaseLock = acquireLock(path);
    expect(JSON.parse(readFileSync(path, "utf8")).pid).toBe(process.pid);
    expect(() => acquireLock(path)).toThrow(
      expect.objectContaining({ exitCode: 5, message: expect.stringContaining(`pid ${process.pid}`) }),
    );
    expect(existsSync(path)).toBe(true);
    releaseLock();
    expect(existsSync(path)).toBe(false);
  });

  it("reports an unreadable lock as unknown", () => {
    const path = lockPath();
    writeFileSync(path, "junk");
    expect(() => acquireLock(path)).toThrow("pid unknown, started unknown");
  });

  it("maps child results", () => {
    const run = createRunner(tmpdir());
    expect(run("node", ["-e", "require('node:fs').writeSync(1, 'hi')"])).toMatchObject({ code: 0, stdout: "hi" });
    expect(run("node", ["-e", "require('node:fs').writeSync(2, 'no\\n'); process.exit(3)"])).toMatchObject({
      code: 3,
      stderr: "no\n",
      timedOut: false,
    });
    expect(run("node", ["-e", "setTimeout(() => {}, 10000)"], { timeoutMs: 200 }).timedOut).toBe(true);
    expect(run("definitely-not-a-command", []).enoent).toBe(true);
  });
});

describe("registry", () => {
  const REGISTRY = ["registry", COMMIT];
  const raw = (name) => `https://raw.githubusercontent.com/o/r/${COMMIT}/assets/screenshots/${name}.png`;

  it("prints the record for the commit and checks every URL", async () => {
    const result = await release(REGISTRY);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      id: "o/my-plugin",
      artifact: { kind: "git", remote: "https://github.com/o/r.git", commit: COMMIT },
      repository: { url: "https://github.com/o/r", commit: COMMIT },
      listing: { media: [raw("a"), raw("b")] },
    });
    expect(result.fetched).toEqual([raw("a"), raw("b")]);
    expect(result.stderr).toContain("release: submit this listing by hand:");
    expect(result.stderr).toContain("getpaseo/plugins");
    expect(result.log).toEqual([
      "git remote get-url origin",
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      `git rev-parse --verify ${COMMIT}^{commit}`,
      `git merge-base --is-ancestor ${COMMIT} refs/remotes/origin/main`,
      `git show ${COMMIT}:paseo-plugin.json`,
    ]);
  });

  it("never locks or runs gh", async () => {
    const { log } = await release(REGISTRY);
    expect(log.some((line) => line === "lock" || line.startsWith("gh"))).toBe(false);
  });

  it.each([[["registry"]], [["registry", COMMIT, "extra"]]])("shows usage for %j", async (argv) => {
    const result = await release(argv);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("usage: release.mjs");
    expect(result.log).toEqual([]);
  });

  it.each(["abc1234", COMMIT.toUpperCase(), `${COMMIT}0`, "v0.3.0"])("rejects %s without running anything", async (sha) => {
    const result = await release(["registry", sha]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("registry needs a full commit sha");
    expect(result.log).toEqual([]);
  });

  it("rejects --submit as unavailable", async () => {
    const result = await release([...REGISTRY, "--submit"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("--submit is not available");
    expect(result.log).toEqual([]);
  });

  it.each([
    ["not on main", failure(1), `${COMMIT} is not on origin/main`],
    ["a failed ancestry check", failure(128), "ancestry check failed"],
    ["a timeout", timeout(), "ancestry check failed"],
  ])("exits 1 when the commit is %s, before any request", async (_name, ancestry, message) => {
    const result = await release(REGISTRY, { script: [["git merge-base", ancestry]] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.fetched).toEqual([]);
  });

  it.each([
    ["not JSON", success("{")],
    ["unreadable", failure(128, "bad object")],
  ])("exits 1 when the manifest at the commit is %s", async (_name, shown) => {
    const result = await release(REGISTRY, { script: [[`git show ${COMMIT}:paseo-plugin.json`, shown]] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`paseo-plugin.json at ${COMMIT}`);
    expect(result.stdout).toBe("");
  });

  it("exits 1 for a commit from before the screenshots were listed", async () => {
    const script = [[`git show ${COMMIT}:paseo-plugin.json`, success('{"id":"my-plugin","media":[]}')]];
    const result = await release(REGISTRY, { script });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`paseo-plugin.json at ${COMMIT} has no media`);
    expect(result.fetched).toEqual([]);
  });

  it("exits 8 with one line per failing URL and prints nothing", async () => {
    const http = (url) => (url === raw("a") ? { status: 404, contentType: "text/plain" } : { error: "timeout" });
    const result = await release(REGISTRY, { http });
    expect(result.code).toBe(8);
    expect(result.stdout).toBe("");
    expect(result.err).toEqual([`release: ${raw("a")} returned 404 text/plain`, `${raw("b")} returned timeout`]);
  });

  it("exits 8 when a URL is not a PNG", async () => {
    const http = () => ({ status: 200, contentType: "text/html" });
    expect((await release(REGISTRY, { http })).code).toBe(8);
  });

  it("redacts credentials in the origin URL", async () => {
    const url = "https://x:ghp_FAKESECRET1234567890abcd@gitlab.com/o/r";
    const result = await release(REGISTRY, { script: [["git remote get-url", success(url)]] });
    expect(result.code).toBe(1);
    expect(result.stderr).not.toContain("FAKESECRET");
  });
});

describe("review fixes", () => {
  const PUSH_URL = "git remote get-url --push";
  const pushCalls = (result) => result.calls.filter((c) => c.args[0] === "push").map((c) => c.args);

  it("never lets git push follow tags", async () => {
    for (const result of [await release(PREPARE), await release(TAG)]) {
      const pushes = pushCalls(result);
      expect(pushes).toHaveLength(1);
      expect(pushes[0]).toContain("--no-follow-tags");
    }
  });

  it("creates the release branch only if it does not exist yet", async () => {
    const [push] = pushCalls(await release(PREPARE));
    expect(push).toContain(`--force-with-lease=${BRANCH_REF}:`);
  });

  it.each([
    ["another repository", "https://github.com/evil/fork.git"],
    ["another host", "https://gitlab.com/o/r.git"],
    ["an ssh form of another repository", "git@github.com:evil/r.git"],
    ["a local path", "/srv/git/r.git"],
  ])("refuses to push when origin pushes to %s", async (_name, url) => {
    for (const argv of [PREPARE, TAG]) {
      const result = await release(argv, { script: [[PUSH_URL, success(`${url}\n`)]] });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("origin pushes to");
      expect(result.mutations()).toEqual([]);
    }
  });

  it("accepts the same repository spelled differently for pushing", async () => {
    for (const url of ["git@github.com:O/R.git", "https://tok@github.com/o/r"]) {
      const result = await release(PREPARE, { script: [[PUSH_URL, success(`${url}\n`)]] });
      expect(result.code).toBe(0);
    }
  });

  it("does not leak push URL credentials", async () => {
    const url = "https://x:ghp_FAKESECRET1234567890abcd@github.com/evil/fork.git";
    const result = await release(PREPARE, { script: [[PUSH_URL, success(url)]] });
    expect(result.stderr).toContain("origin pushes to");
    expect(result.stderr).not.toContain("FAKESECRET");
  });

  it("finds the merged pull request whatever case the owner is written in", async () => {
    const merged = pr({ state: "MERGED", headRepositoryOwner: { login: "O" } });
    const result = await release(TAG, { script: [["gh pr list", success(JSON.stringify([merged]))]] });
    expect(result.code).toBe(0);
  });

  it("compares pull request owners without regard to case", () => {
    const query = { owner: "BearyJD", headRef: "release/v0.3.0", state: "OPEN" };
    expect(matchPrs([pr({ headRepositoryOwner: { login: "bearyjd" } })], query).kind).toBe("one");
  });

  it("checks main ancestry against the fully qualified ref", async () => {
    for (const result of [await release(TAG), await release(["registry", COMMIT])]) {
      const checks = result.log.filter((line) => line.startsWith("git merge-base"));
      expect(checks).toHaveLength(1);
      expect(checks[0]).toContain("refs/remotes/origin/main");
    }
  });

  it("does not take a tag object for a commit in registry", async () => {
    const tagObject = "9".repeat(40);
    const script = [[`git rev-parse --verify ${tagObject}^{commit}`, success(`${COMMIT}\n`)]];
    const result = await release(["registry", tagObject], { script });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`${tagObject} is not a commit`);
    expect(result.stderr).toContain(COMMIT);
    expect(result.fetched).toEqual([]);
  });

  it("rejects an unknown object in registry", async () => {
    const unknown = "8".repeat(40);
    const script = [[`git rev-parse --verify ${unknown}^{commit}`, failure(128)]];
    const result = await release(["registry", unknown], { script });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(`unknown commit ${unknown}`);
  });
});

describe("second review fixes", () => {
  const PUSH_URLS = "git remote get-url --push --all";
  const urls = (...list) => success(`${list.join("\n")}\n`);

  it("checks every push URL, not only the first", async () => {
    for (const argv of [PREPARE, TAG]) {
      const second = urls("https://github.com/o/r.git", "https://github.com/evil/fork.git");
      const result = await release(argv, { script: [[PUSH_URLS, second]] });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("origin pushes to evil/fork");
      expect(result.mutations()).toEqual([]);
    }
  });

  it("accepts several push URLs that all name this repository", async () => {
    const same = urls("https://github.com/o/r.git", "git@github.com:O/R.git", "ssh://git@github.com/o/r.git");
    expect((await release(PREPARE, { script: [[PUSH_URLS, same]] })).code).toBe(0);
  });

  it.each(["ssh://git@github.com/o/r.git", "ssh://github.com:22/o/r", "ssh://git@github.com/o/r"])(
    "accepts the ssh push URL %s",
    async (url) => {
      expect((await release(PREPARE, { script: [[PUSH_URLS, urls(url)]] })).code).toBe(0);
    },
  );

  it.each([
    "https://mirror.example/o/r?access_token=example-secret",
    "https://mirror.example/o/r#frag-secret",
    "https://user:pw-secret@mirror.example/o/r",
  ])("never prints a rejected push URL: %s", async (url) => {
    const result = await release(PREPARE, { script: [[PUSH_URLS, urls(url)]] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("origin pushes to a destination that is not a GitHub repository");
    expect(result.stderr).not.toMatch(/secret|mirror\.example/);
  });

  it("fetches main into its tracking ref before any ancestry check", async () => {
    for (const result of [await release(PREPARE), await release(TAG), await release(["registry", COMMIT])]) {
      const fetch = result.calls.find((c) => c.args[0] === "fetch");
      expect(fetch.args).toEqual(["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    }
  });
});

describe("third review fixes", () => {
  const PUSH_URLS = "git remote get-url --push --all";
  const urls = (...list) => success(`${list.join("\n")}\n`);

  it.each([
    "https://github.com/o/r.git/",
    "https://github.com:443/o/r",
    "https://GitHub.com/O/R",
    "ssh://git@GitHub.com/O/R",
    "ssh://git@github.com:22/O/R",
  ])("accepts %s as a spelling of the repository", (url) => {
    expect(parseRepo(url)).toEqual({ owner: expect.stringMatching(/^o$/i), repo: expect.stringMatching(/^r$/i) });
  });

  it.each([
    "https://example.invalid?x=@github.com/o/r",
    "https://example.invalid#@github.com/o/r",
    "https://user@evil.example@github.com/o/r",
    "https://github.com.evil.example/o/r",
    "https://github.com/o/r?access_token=x",
    "https://github.com/o/r#frag",
    "https://github.com:8443/o/r",
    "ssh://git@github.com.evil.example/o/r",
  ])("rejects %s", (url) => {
    expect(parseRepo(url)).toBeNull();
  });

  it("refuses a second push URL on another host that only mentions github.com in a query", async () => {
    const second = urls("https://github.com/o/r.git", "https://example.invalid?x=@github.com/o/r");
    const result = await release(PREPARE, { script: [[PUSH_URLS, second]] });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("origin pushes to a destination that is not a GitHub repository");
    expect(result.mutations()).toEqual([]);
  });

  it("accepts other spellings of the same repository among several push URLs", async () => {
    const spellings = urls("https://github.com/o/r.git", "https://github.com/o/r.git/", "https://github.com:443/o/r", "ssh://git@GitHub.com/O/R");
    expect((await release(PREPARE, { script: [[PUSH_URLS, spellings]] })).code).toBe(0);
  });

  it("never prints an origin URL that cannot be parsed", async () => {
    for (const url of ["https://github.com/o/r?access_token=fixture-secret", "https://x:fixture-secret@example.invalid/o/r", "/srv/fixture-secret/r.git"]) {
      const result = await release(PREPARE, { script: [["git remote get-url origin", success(url)]] });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("cannot parse origin URL");
      expect(result.stderr).not.toContain("fixture-secret");
    }
  });
});
