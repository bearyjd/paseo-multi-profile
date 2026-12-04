// Pure CHANGELOG.md parsing and version arithmetic. No I/O.
// Line numbers are 0-based; a section's `end` is exclusive.

export class ChangelogError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ChangelogError";
    this.code = code;
  }
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LINK_DEF = /^\[([^\]]+)\]:\s/;
const UNRELEASED = /^## \[Unreleased\]( |$)/;
const RELEASE_HEADING = /^## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$/;

export const isVersion = (v) =>
  typeof v === "string" && VERSION.test(v) && v.split(".").every((n) => Number.isSafeInteger(Number(n)));

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const versionHeading = (v) => new RegExp(`^## \\[${escapeRegExp(v)}\\]( |$)`);
const isBlank = (line) => line.trim() === "";
const isEmptyBody = (lines) => lines.every((l) => isBlank(l) || l.startsWith("### "));

/** A fence line as CommonMark reads it: a backtick fence's info string cannot contain a backtick. */
function parseFence(line) {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match || (match[1][0] === "`" && match[2].includes("`"))) return null;
  return { char: match[1][0], length: match[1].length, rest: match[2] };
}

/**
 * Walks the lines once. `mask[i]` is true for a fence line or a line inside a fence (headings
 * there are example text); `open` is true when the last fence is never closed.
 */
function scanFences(lines) {
  let open = null;
  const mask = lines.map((line) => {
    const fence = parseFence(line);
    if (open === null) {
      if (!fence) return false;
      open = { char: fence.char, length: fence.length };
      return true;
    }
    // Only spaces and tabs may follow a closing fence, so a non-breaking space does not close it.
    if (fence && fence.char === open.char && fence.length >= open.length && /^[ \t]*$/.test(fence.rest)) {
      open = null;
    }
    return true;
  });
  return { mask, open: open !== null };
}

const fenceMask = (lines) => scanFences(lines).mask;
const hasOpenFence = (lines) => scanFences(lines).open;

function splitLines(text) {
  return text.replace(/\r\n/g, "\n").split("\n");
}

/** Index of the first line of the trailing run of blank and link-definition lines. */
function footerStart(lines) {
  let i = lines.length;
  while (i > 0 && (isBlank(lines[i - 1]) || LINK_DEF.test(lines[i - 1]))) i--;
  return i;
}

function trimBlank(lines) {
  let from = 0;
  let to = lines.length;
  while (from < to && isBlank(lines[from])) from++;
  while (to > from && isBlank(lines[to - 1])) to--;
  return lines.slice(from, to);
}

function headingIndexes(lines, regex) {
  const fenced = fenceMask(lines);
  return lines.flatMap((line, i) => (!fenced[i] && regex.test(line) ? [i] : []));
}

function sectionAt(lines, start) {
  const footer = footerStart(lines);
  const fenced = fenceMask(lines);
  let end = start + 1;
  while (end < footer && (fenced[end] || !lines[end].startsWith("## "))) end++;
  return { start, end, bodyLines: trimBlank(lines.slice(start + 1, end)) };
}

export function findSection(text, version) {
  if (!isVersion(version)) throw new ChangelogError("BAD_VERSION", `bad version "${version}"`);
  const lines = splitLines(text);
  const found = headingIndexes(lines, versionHeading(version));
  if (found.length === 0) {
    throw new ChangelogError("NO_SECTION", `no section "## [${version}]" in CHANGELOG.md`);
  }
  if (found.length > 1) {
    throw new ChangelogError(
      "DUPLICATE_SECTION",
      `duplicate section "## [${version}]" (${found.length} headings)`,
    );
  }
  const { start, end, bodyLines } = sectionAt(lines, found[0]);
  if (isEmptyBody(bodyLines)) {
    throw new ChangelogError("EMPTY_SECTION", `section "## [${version}]" is empty`);
  }
  return { version, heading: lines[start], body: bodyLines.join("\n"), start, end };
}

/** The Unreleased body, or '' when it holds nothing but blank lines and ### headings. */
export function unreleasedBody(text) {
  const lines = splitLines(text);
  const found = headingIndexes(lines, UNRELEASED);
  if (found.length === 0) {
    throw new ChangelogError("NO_SECTION", 'no section "## [Unreleased]" in CHANGELOG.md');
  }
  if (found.length > 1) {
    throw new ChangelogError(
      "DUPLICATE_SECTION",
      `duplicate section "## [Unreleased]" (${found.length} headings)`,
    );
  }
  const { bodyLines } = sectionAt(lines, found[0]);
  return isEmptyBody(bodyLines) ? "" : bodyLines.join("\n");
}

/** Structural problems, one string each. */
export function lint(text) {
  const lines = splitLines(text);
  const problems = [];
  const unreleased = headingIndexes(lines, UNRELEASED).length;
  if (unreleased !== 1) {
    problems.push(`expected exactly one "## [Unreleased]" heading, found ${unreleased}`);
  }
  const versions = new Map();
  const labels = new Map();
  const fenced = fenceMask(lines);
  if (hasOpenFence(lines)) problems.push("unclosed code fence");
  for (const [i, line] of lines.entries()) {
    if (fenced[i]) continue;
    const version = /^## \[([^\]]*)\]/.exec(line)?.[1];
    if (version !== undefined && !UNRELEASED.test(line)) {
      versions.set(version, (versions.get(version) ?? 0) + 1);
    }
    if (line.startsWith("## [") && !UNRELEASED.test(line) && !RELEASE_HEADING.test(line)) {
      problems.push(`heading "${line}" is not "## [x.y.z] - YYYY-MM-DD"`);
    }
    const label = LINK_DEF.exec(line)?.[1];
    if (label !== undefined) {
      // CommonMark matches link labels case-insensitively.
      const key = label.toLowerCase();
      const seen = labels.get(key);
      labels.set(key, { label: seen?.label ?? label, count: (seen?.count ?? 0) + 1 });
    }
  }
  for (const [version, count] of versions) {
    if (count > 1) problems.push(`duplicate section "## [${version}]"`);
  }
  for (const { label, count } of labels.values()) {
    if (count > 1) problems.push(`duplicate link definition "[${label}]"`);
  }
  return problems;
}

function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

/** Moves the Unreleased entries under a new version heading and updates the links. */
export function rollUnreleased(text, version, date, repoUrl) {
  const fail = (reason) => {
    throw new ChangelogError("ROLL_PRECONDITION", reason);
  };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = splitLines(text);

  const problems = lint(text);
  if (problems.length > 0) fail(problems[0]);
  if (!isVersion(version)) fail(`bad version "${version}"`);
  if (!DATE.test(date)) fail(`bad date "${date}"`);
  if (headingIndexes(lines, versionHeading(version)).length > 0) {
    fail(`section "## [${version}]" already exists`);
  }
  const { start, end, bodyLines } = sectionAt(lines, headingIndexes(lines, UNRELEASED)[0]);
  if (isEmptyBody(bodyLines)) fail('section "## [Unreleased]" is empty');

  const fencedIn = fenceMask(lines);
  const previous = lines
    .map((line, i) => (fencedIn[i] ? undefined : /^## \[(\d+\.\d+\.\d+)\]/.exec(line)?.[1]))
    .filter((v) => v !== undefined && compareVersions(v, version) < 0)
    .sort(compareVersions)
    .at(-1);

  let rest = lines.slice(end);
  while (rest.length > 0 && isBlank(rest[0])) rest = rest.slice(1);
  const out = [
    ...lines.slice(0, start),
    "## [Unreleased]",
    "",
    `## [${version}] - ${date}`,
    "",
    ...bodyLines,
    "",
    ...rest,
  ];
  while (out.length > 0 && isBlank(out[out.length - 1])) out.pop();

  const unreleasedLink = `[Unreleased]: ${repoUrl}/compare/v${version}...HEAD`;
  const versionLink = previous
    ? `[${version}]: ${repoUrl}/compare/v${previous}...v${version}`
    : `[${version}]: ${repoUrl}/releases/tag/v${version}`;
  const fencedOut = fenceMask(out);
  const at = out.findIndex((line, i) => !fencedOut[i] && /^\[Unreleased\]:/i.test(line));
  if (at >= 0) {
    out.splice(at, 1, unreleasedLink, versionLink);
  } else {
    if (!LINK_DEF.test(out[out.length - 1])) out.push("");
    out.push(unreleasedLink, versionLink);
  }
  out.push("");

  const result = out.join(eol);
  const after = lint(result);
  if (after.length > 0) fail(after[0]);
  return result;
}

export function nextVersion(current, arg) {
  if (!isVersion(current)) {
    throw new ChangelogError("BAD_VERSION", `bad version "${current}"`);
  }
  const [major, minor, patch] = current.split(".").map(Number);
  const bumps = { patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0`, major: `${major + 1}.0.0` };
  if (Object.hasOwn(bumps, arg)) {
    const bumped = bumps[arg];
    // A component at the limit of exact counting has no valid successor.
    if (!isVersion(bumped)) throw new ChangelogError("BAD_VERSION", `${current} cannot be bumped by ${arg}: the result is too large`);
    return bumped;
  }
  if (!isVersion(arg)) {
    throw new ChangelogError("BAD_BUMP", "bump must be patch, minor, major or x.y.z");
  }
  if (compareVersions(arg, current) <= 0) {
    throw new ChangelogError("NOT_GREATER", `${arg} is not greater than ${current}`);
  }
  return arg;
}
