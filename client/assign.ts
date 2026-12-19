import { assignmentPlan } from "../shared/profiles";

type WorkspaceHandle = {
  setLabel(label: string, options: { assigned: boolean }): Promise<unknown>;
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


const inFlightAssignments = new Set<string>();

/** Shares the assignment guard across the Profiles screen and every sidebar instance. */
export async function assignWorkspace(
  reference: { hostId: string; key: string },
  handle: WorkspaceHandle,
  labels: readonly string[],
  next: string | null,
): Promise<void> {
  const key = JSON.stringify([reference.hostId, reference.key]);
  if (inFlightAssignments.has(key)) throw new Error("A profile assignment is already in progress.");
  inFlightAssignments.add(key);
  try {
    await assignProfile(handle, labels, next);
  } finally {
    inFlightAssignments.delete(key);
  }
}
