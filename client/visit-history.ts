import { MAX_RECENT_WORKSPACES } from "../shared/profiles";

/** Adds visits that are not saved yet to the saved history, keeping only the newest. */
export function mergeVisits(
  openedAt: Readonly<Record<string, number>>,
  visits: Iterable<readonly [string, number]>,
): Record<string, number> {
  const merged = new Map(Object.entries(openedAt));
  for (const [key, time] of visits) merged.set(key, Math.max(time, merged.get(key) ?? 0));
  return Object.fromEntries([...merged].sort(([, a], [, b]) => b - a).slice(0, MAX_RECENT_WORKSPACES));
}

/**
 * Visits not saved yet. It lives outside the sidebar view so that closing the view during a save,
 * or between retries, does not lose them.
 */
export const unsavedVisits = new Map<string, number>();
