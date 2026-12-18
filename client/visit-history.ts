import { MAX_RECENT_WORKSPACES } from "../shared/profiles";

/** Adds visits that are not saved yet to the saved history, keeping only the newest. */
export function mergeVisits(
  openedAt: Readonly<Record<string, number>>,
  visits: Iterable<readonly [string, number]>,
): Record<string, number> {
  const merged = new Map(Object.entries(openedAt));
  for (const [key, time] of visits) {
    // Delete first: setting an existing key would keep its old place, and place is the arrival order.
    const before = merged.get(key) ?? 0;
    merged.delete(key);
    merged.set(key, Math.max(time, before));
  }
  // Saved visits come first and unsaved ones after: of equal times the later arrival is the newer.
  const ranked = [...merged].map((entry, order) => ({ entry, order }));
  ranked.sort((a, b) => b.entry[1] - a.entry[1] || b.order - a.order);
  const keep = new Set(ranked.slice(0, MAX_RECENT_WORKSPACES).map(({ entry }) => entry[0]));
  // Returned oldest arrival first, as it came in, so merging the result again keeps the same order.
  return Object.fromEntries([...merged].filter(([key]) => keep.has(key)));
}

/**
 * Visits not saved yet. It lives outside the sidebar view so that closing the view during a save,
 * or between retries, does not lose them.
 */
export const unsavedVisits = new Map<string, number>();

/** Adds a visit to the queue, keeping only the newest MAX_RECENT_WORKSPACES so it cannot grow unbounded. */
export function queueVisit(queue: Map<string, number>, key: string, time: number): void {
  queue.delete(key);
  queue.set(key, time);
  if (queue.size <= MAX_RECENT_WORKSPACES) return;
  // Insertion order is arrival order: of equal times the later arrival is the newer.
  const ranked = [...queue].map((entry, order) => ({ entry, order }));
  ranked.sort((a, b) => b.entry[1] - a.entry[1] || b.order - a.order);
  const keep = new Set(ranked.slice(0, MAX_RECENT_WORKSPACES).map(({ entry }) => entry[0]));
  for (const key of [...queue.keys()]) if (!keep.has(key)) queue.delete(key);
}

/** The history the sidebar shows: the saved one when readable, plus visits not saved yet. */
export function displayedHistory(
  history: { status: string; values?: { openedAt: Readonly<Record<string, number>> } },
  visits: Iterable<readonly [string, number]>,
): Record<string, number> {
  return mergeVisits(history.status === "ready" && history.values ? history.values.openedAt : {}, visits);
}
