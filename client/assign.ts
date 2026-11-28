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

