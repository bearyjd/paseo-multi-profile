import { lock } from "./assign-lock";
import { assignmentPlan } from "../shared/profiles";

type WorkspaceHandle = {
  setLabel(label: string, options: { assigned: boolean }): Promise<unknown>;
  refresh?(): Promise<{ labels?: readonly string[] } | null>;
};

/** Make a workspace belong to exactly one profile (or none), whatever labels it carries now. */
export async function assignProfile(
  handle: WorkspaceHandle,
  labels: readonly string[],
  next: string | null,
): Promise<void> {
  const plan = assignmentPlan(labels, next);
  if (plan.add) await handle.setLabel(plan.add, { assigned: true });
  for (const label of plan.remove) await handle.setLabel(label, { assigned: false });
}


/**
 * `assignProfile` for one workspace, queued behind any other assignment to it (a bulk run, Undo,
 * another screen). Labels are read again once the turn comes, so a stale view cannot decide the edit.
 */
export function assignProfileQueued(
  hostId: string,
  key: string,
  handle: WorkspaceHandle,
  labels: readonly string[],
  next: string | null,
): Promise<void> {
  return lock(hostId, key, async () => {
    let live = labels;
    try {
      const fresh = await handle.refresh?.();
      if (fresh) live = fresh.labels ?? [];
    } catch {
      // Keep the labels the caller saw; the edit is still add first, then remove.
    }
    await assignProfile(handle, live, next);
  });
}
