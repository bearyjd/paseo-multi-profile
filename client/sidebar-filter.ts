// Pure logic for the sidebar's text filter. It holds no host imports, so tests can reach it.
// The filter text is per device and per session (component state); nothing here is saved.
import { DEFAULT_RECENT_LIMIT, RECENT_WORKSPACES } from "../shared/profiles";

export const MAX_FILTER_LENGTH = 100;
const ECHO_LIMIT = 40;

type Keyed = { key: string };

/** The text the user typed, trimmed only. Used in copy, never for matching. */
export function displayText(text: string): string {
  return text.trim();
}

/** The needle: trimmed, NFC, lower-cased. Null when the text is blank (no filter). */
export function normalizeFilter(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  return trimmed.normalize("NFC").toLowerCase();
}

/** Case-insensitive literal substring test. The needle comes from normalizeFilter. */
export function matchesFilter(needle: string, text: string): boolean {
  return text.normalize("NFC").toLowerCase().includes(needle);
}

type Matchable = {
  background: boolean;
  title: string | null;
  name: string;
  projectDisplayName: string;
};

/** A workspace is kept when its shown label or its project's name matches. Background ones never are. */
export function workspaceMatches(needle: string, workspace: Matchable): boolean {
  if (workspace.background) return false;
  return (
    matchesFilter(needle, workspace.title ?? workspace.name) ||
    matchesFilter(needle, workspace.projectDisplayName)
  );
}

/** The query predicate the view hands to useWorkspaces. With no needle nothing matches. */
export function matchWhere(needle: string | null): (workspace: Matchable) => boolean {
  return (workspace) => needle !== null && workspaceMatches(needle, workspace);
}

/** The key set the view builds from the refs the matching query returned. */
export function keysOf(refs: readonly Keyed[]): Set<string> {
  return new Set(refs.map((item) => item.key));
}

/** Reference model of the view's query: keys of the workspaces matchWhere accepts. */
export function keepSet(
  workspaces: readonly (Matchable & { ref: Keyed })[],
  needle: string | null,
): Set<string> {
  return keysOf(workspaces.filter(matchWhere(needle)).map((workspace) => workspace.ref));
}

/** At most MAX_FILTER_LENGTH characters (code points), never ending in half of a surrogate pair. */
export function limitFilterText(text: string): string {
  const chars = Array.from(text).slice(0, MAX_FILTER_LENGTH);
  const last = chars.at(-1);
  if (last !== undefined && last.length === 1) {
    const unit = last.charCodeAt(0);
    if (unit >= 0xd800 && unit <= 0xdbff) chars.pop();
  }
  return chars.join("");
}

export function filterRefs<R extends Keyed>(refs: readonly R[], keep: ReadonlySet<string>): R[] {
  return refs.filter((item) => keep.has(item.key));
}

type GroupLike = { items: readonly Keyed[] };
type SectionLike<G extends GroupLike> = { count: number; groups: G[] };

/** Prune sections to the kept refs. Empty groups and sections go; counts are recomputed. */
export function filterSections<G extends GroupLike, S extends SectionLike<G>>(
  sections: readonly S[],
  keep: ReadonlySet<string>,
): S[] {
  const out: S[] = [];
  for (const section of sections) {
    const groups: G[] = [];
    let count = 0;
    for (const group of section.groups) {
      const items = group.items.filter((item) => keep.has(item.key));
      if (items.length === 0) continue;
      groups.push({ ...group, items });
      count += items.length;
    }
    if (groups.length > 0) out.push({ ...section, count, groups });
  }
  return out;
}

/** Recent is cut to its limit first, then filtered. A null keep set means no filter. */
export function composeList<R extends Keyed>(
  refs: readonly R[],
  limit: number,
  keep: ReadonlySet<string> | null,
): R[] {
  const cut = refs.slice(0, limit);
  return keep ? filterRefs(cut, keep) : cut;
}

function echo(text: string): string {
  const chars = Array.from(displayText(text));
  return chars.length > ECHO_LIMIT ? `${chars.slice(0, ECHO_LIMIT).join("")}…` : chars.join("");
}

/** Footer line. `text` is the display text, or null when no filter is active. */
export function filterSummary(shown: number, text: string | null, hidden: number): string {
  const tail = hidden > 0 ? `, ${hidden} background workspace${hidden === 1 ? "" : "s"} hidden` : "";
  if (text === null) return `${shown} workspace${shown === 1 ? "" : "s"} shown${tail}`;
  return `${shown} workspace${shown === 1 ? " matches" : "s match"} "${echo(text)}"${tail}`;
}

export function emptyMessage(text: string): string {
  return `No workspaces match "${echo(text)}".`;
}

/** initial: the list was empty before filtering. filtered: a needle hid everything. */
export function emptyKind(
  unfilteredCount: number,
  keptCount: number,
  needle: string | null,
): "none" | "initial" | "filtered" {
  if (unfilteredCount === 0) return "initial";
  if (needle !== null && keptCount === 0) return "filtered";
  return "none";
}

/**
 * A header tap. While filtering only the in-memory set changes; otherwise only the saved set does.
 * Inputs are never modified.
 */
export function nextCollapse(
  filtering: boolean,
  saved: ReadonlySet<string>,
  temporary: ReadonlySet<string>,
  key: string,
): { saved: ReadonlySet<string>; temporary: ReadonlySet<string> } {
  const flip = (set: ReadonlySet<string>) => {
    const next = new Set(set);
    if (!next.delete(key)) next.add(key);
    return next;
  };
  return filtering ? { saved, temporary: flip(temporary) } : { saved: flip(saved), temporary };
}

/** Whether a header's section shows its rows: while filtering only the in-memory set counts. */
export function isSectionOpen(
  filtering: boolean,
  saved: ReadonlySet<string>,
  temporary: ReadonlySet<string>,
  key: string,
): boolean {
  return !(filtering ? temporary : saved).has(key);
}

/** What a header tap does: change the in-memory set while filtering, else the saved layout. */
export function headerAction(
  filtering: boolean,
  saved: ReadonlySet<string>,
  temporary: ReadonlySet<string>,
  key: string,
): { kind: "temporary"; set: ReadonlySet<string> } | { kind: "saved"; collapsed: string[] } {
  const next = nextCollapse(filtering, saved, temporary, key);
  return filtering
    ? { kind: "temporary", set: next.temporary }
    : { kind: "saved", collapsed: [...next.saved] };
}

export type TemporaryCollapse = {
  set: ReadonlySet<string>;
  context: { text: string; active: string };
};

/** The stored temporary collapses are discarded, not just hidden, once the text or chip changed. */
export function reconcileTemporary(
  state: TemporaryCollapse,
  context: { text: string; active: string },
): TemporaryCollapse {
  if (state.context.text === context.text && state.context.active === context.active) return state;
  return { set: new Set(), context };
}

export function shouldResetRows(prevText: string, nextText: string): boolean {
  return prevText !== nextText;
}

type RecentState = { status: string; values?: { limit: number } };

/** The saved Recent limit, or the default while settings are loading or unreadable. */
export function recentLimit(state: RecentState): number {
  return state.status === "ready" && state.values ? state.values.limit : DEFAULT_RECENT_LIMIT;
}

export function recentLimitNote(active: string, needle: string | null, state: RecentState): boolean {
  return active === RECENT_WORKSPACES && needle !== null && state.status !== "ready";
}

/** Name used in a failure message: the workspace and its project, since labels repeat across projects. */
export function failureLabel(workspaceLabel: string, projectName: string): string {
  return `${workspaceLabel} in ${projectName}`;
}

/** Error line text that names the workspace and what was attempted. */
export function describeOperationError(action: string, workspaceLabel: string, cause: unknown): string {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return `Could not ${action} ${workspaceLabel}: ${reason}`;
}

/** The SDK can resolve an archive with an error value instead of rejecting; make that a failure. */
export function throwOnArchiveError(result: { error?: string | null } | null | undefined): void {
  if (result?.error) throw new Error(result.error);
}

/**
 * Run one row operation (move, pin, archive) with view-level bookkeeping, so it survives the row
 * leaving the filtered list. One operation per workspace at a time: a second request while one is
 * running does nothing (returns false) and leaves any shown error alone. Starting an operation
 * clears the previous error; a failure is reported with the workspace named.
 */
export async function runGuarded(options: {
  inFlight: Set<string>;
  key: string;
  workspaceLabel: string;
  action: string;
  run(): Promise<unknown>;
  onStart(): void;
  onError(message: string): void;
  onChange(): void;
}): Promise<boolean> {
  const { inFlight, key } = options;
  if (inFlight.has(key)) return false;
  inFlight.add(key);
  options.onStart();
  options.onChange();
  try {
    await options.run();
    return true;
  } catch (cause) {
    options.onError(describeOperationError(options.action, options.workspaceLabel, cause));
    return false;
  } finally {
    inFlight.delete(key);
    options.onChange();
  }
}

/**
 * Identity of what a screen reader should hear: the count and the empty state. Null when no filter
 * is active. Typing more text that leaves both unchanged gives the same signature, so no repeat.
 */
export function announcementSignature(
  filtering: boolean,
  shown: number,
  empty: "none" | "initial" | "filtered",
): string | null {
  return filtering ? `${shown}|${empty}` : null;
}

/** Outstanding failures, one per workspace key, so a second failure never hides the first. */
export type OperationErrors = ReadonlyMap<string, string>;

/** No failures. Starting any operation resets to this, as the next operation replaces the last report. */
export const NO_OPERATION_ERRORS: OperationErrors = new Map();

export function withOperationError(errors: OperationErrors, key: string, message: string): OperationErrors {
  const next = new Map(errors);
  next.set(key, message);
  return next;
}

/** Drops one workspace's failure (it was dismissed). */
export function withoutOperationError(errors: OperationErrors, key: string): OperationErrors {
  if (!errors.has(key)) return errors;
  const next = new Map(errors);
  next.delete(key);
  return next;
}

/**
 * True when the announcement for this signature has not been spoken yet. A null signature (no
 * filter) is never spoken. The caller remembers the last spoken signature and resets it to null
 * when the filter ends, so a later filter can be announced again.
 */
export function shouldAnnounce(lastSpoken: string | null, signature: string | null): boolean {
  return signature !== null && signature !== lastSpoken;
}

/** True when any workspace of the list is in either activity set. */
export function anyActive(
  items: readonly Keyed[],
  fromAgents: ReadonlySet<string>,
  reported: ReadonlySet<string>,
): boolean {
  return items.some((item) => fromAgents.has(item.key) || reported.has(item.key));
}
