// Decisions behind `release.mjs prepare` and `tag`. All I/O goes through the `run` argument:
// run(cmd, args) => { code, stdout, stderr, timedOut, enoent }

/** True only when the command ran to completion and exited 0. */
export const ok = (result) => result.code === 0 && !result.timedOut && !result.enoent;

export class LookupError extends Error {
  constructor(result) {
    super("lookup failed");
    this.name = "LookupError";
    this.result = result;
  }
}

/** Hides URL credentials and GitHub tokens. */
export function redact(text) {
  return String(text)
    .replace(/([a-z+]+:\/\/)[^/@\s]*@/gi, "$1[redacted]@")
    .replace(/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/g, "[redacted]");
}

export function parseRepo(url) {
  // The host must be github.com: user info cannot contain "?" or "#", so text in a query or fragment
  // is never taken for the authority. Host case, a trailing slash and the default https port are fine.
  const match =
    /^(?:https:\/\/(?:[^/@\s?#]*@)?github\.com(?::443)?\/|ssh:\/\/(?:[^/@\s?#]+@)?github\.com(?::\d+)?\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  return match ? { owner: match[1], repo: match[2] } : null;
}

function lsRemote(run, args) {
  const result = run("git", ["ls-remote", ...args]);
  if (!ok(result)) throw new LookupError(result);
  return result.stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [sha, ref] = line.trim().split(/\s+/);
      return { sha, ref };
    });
}

/** The commit origin's tag points at, peeling an annotated tag. */
export function remoteTagState(run, tag) {
  const ref = `refs/tags/${tag}`;
  const rows = lsRemote(run, ["origin", ref, `${ref}^{}`]);
  const row = rows.find((r) => r.ref === `${ref}^{}`) ?? rows.find((r) => r.ref === ref);
  return row ? { present: true, commit: row.sha } : { present: false };
}

export function remoteBranchSha(run, branch) {
  const ref = `refs/heads/${branch}`;
  return lsRemote(run, ["--heads", "origin", ref]).find((r) => r.ref === ref)?.sha ?? null;
}

/** What to do about a tag, given the commits it points at locally and on origin. */
export function reconcileTag({ local, remote, target }) {
  if (local === null && remote === null) return "create";
  if (local === target && remote === null) return "push";
  if (remote === target && (local === null || local === target)) return "done";
  return "mismatch";
}

/** Pull requests from this repository's own `headRef` branch in the given state. */
export function matchPrs(list, { owner, headRef, headSha, state }) {
  const matches = list.filter(
    (pr) =>
      !pr.isCrossRepository &&
      pr.headRepositoryOwner?.login?.toLowerCase() === owner.toLowerCase() &&
      pr.headRefName === headRef &&
      pr.state === state &&
      (headSha === undefined || pr.headRefOid === headSha),
  );
  if (matches.length === 0) return { kind: "none" };
  if (matches.length > 1) return { kind: "many" };
  return { kind: "one", pr: matches[0] };
}

/** package.json or package-lock.json text with the version replaced. `kind` is "package" or "lock". */
export function writeVersion(text, version, kind) {
  const json = JSON.parse(text);
  json.version = version;
  if (kind === "lock") {
    if (!json.packages?.[""]) throw new Error('package-lock.json has no packages[""] entry');
    json.packages[""].version = version;
  }
  const result = `${JSON.stringify(json, null, 2)}\n`;
  return text.includes("\r\n") ? result.replace(/\n/g, "\r\n") : result;
}
