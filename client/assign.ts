import { assignmentPlan } from "../shared/profiles";

const pendingAssignments = new Map<string, number>();
const importingHosts = new Set<string>();

/** Prevent an import from reviving membership while a local label write is still pending. */
export async function saveImportedProfiles<T>(hostId: string, save: () => Promise<T>): Promise<T> {
  if (pendingAssignments.has(hostId) || importingHosts.has(hostId)) {
    throw new Error("Wait for the current profile operation to finish, then check the import again.");
  }
  importingHosts.add(hostId);
  try {
    return await save();
  } finally {
    importingHosts.delete(hostId);
  }
}

type WorkspaceHandle = {
  setLabel(label: string, options: { assigned: boolean }): Promise<unknown>;
};

/** Make a workspace belong to exactly one profile (or none), whatever labels it carries now. */
export async function assignProfile(
  hostId: string,
  handle: WorkspaceHandle,
  labels: readonly string[],
  next: string | null,
): Promise<void> {
  if (importingHosts.has(hostId)) throw new Error("Wait for profile import to finish.");
  pendingAssignments.set(hostId, (pendingAssignments.get(hostId) ?? 0) + 1);
  try {
    const plan = assignmentPlan(labels, next);
    if (plan.add) await handle.setLabel(plan.add, { assigned: true });
    for (const label of plan.remove) await handle.setLabel(label, { assigned: false });
  } finally {
    const remaining = pendingAssignments.get(hostId)! - 1;
    if (remaining === 0) pendingAssignments.delete(hostId);
    else pendingAssignments.set(hostId, remaining);
  }
}

