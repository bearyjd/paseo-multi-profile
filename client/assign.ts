import { lock, profileChangedSince, profileEpoch, profileStatus } from "./assign-lock";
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
  /** Profile change count when the press happened; defaults to now (the call). */
  since: number = profileEpoch(),
): Promise<void> {
  return lock(hostId, key, async () => {
    let live = labels;
    if (handle.refresh) {
      // A failed or empty read stops the edit: the labels the caller saw may predate a run that
      // was ahead in the queue, and a write planned from them could undo it.
      let fresh: { labels?: readonly string[] } | null;
      try {
        fresh = await handle.refresh();
      } catch {
        throw new Error("Could not read this workspace's current profile; nothing was changed. Try again.");
      }
      if (!fresh) throw new Error("This workspace no longer exists.");
      live = fresh.labels ?? [];
    }
    // The profile may have been removed while this waited; writing its label now would orphan it.
    // Only a removal a screen has seen blocks the edit: with no screen open the status is unknown.
    if (next !== null && profileStatus(hostId, next) === "removed") {
      throw new Error("This profile was removed; nothing was changed.");
    }
    // The id may now mean another profile, deleted and created again while this waited.
    if (next !== null && profileChangedSince(hostId, next, since)) {
      throw new Error("This profile was removed or created again; nothing was changed.");
    }
    await assignProfile(handle, live, next);
  });
}


/**
 * Removes one label from a workspace under the same lock as assignments, after reading the live
 * labels, so cleanup after a profile removal cannot interleave with a write in progress.
 */
export function removeLabelQueued(hostId: string, key: string, handle: WorkspaceHandle, label: string): Promise<void> {
  return lock(hostId, key, async () => {
    if (handle.refresh) {
      const fresh = await handle.refresh();
      if (!fresh || !(fresh.labels ?? []).includes(label)) return;
    }
    await handle.setLabel(label, { assigned: false });
  });
}
