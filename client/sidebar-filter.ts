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

/** Keys of the kept workspaces. With no needle nothing is kept (callers then do not filter). */
export function keepSet(
  workspaces: readonly (Matchable & { ref: Keyed })[],
  needle: string | null,
): Set<string> {
  const keep = new Set<string>();
  if (needle === null) return keep;
  for (const workspace of workspaces) {
    if (workspaceMatches(needle, workspace)) keep.add(workspace.ref.key);
  }
  return keep;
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

/** The temporary collapse set is dropped whenever the filter text or the chip changes. */
export function temporaryAfterChange(
  temporary: ReadonlySet<string>,
  prev: { text: string; active: string },
  next: { text: string; active: string },
): ReadonlySet<string> {
  return prev.text === next.text && prev.active === next.active ? temporary : new Set();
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

/** Hand an operation failure to the view-level error line, outside any filtered row. */
export function reportOperationError(report: (message: string | null) => void, cause: unknown): void {
  report(cause instanceof Error ? cause.message : String(cause));
}
