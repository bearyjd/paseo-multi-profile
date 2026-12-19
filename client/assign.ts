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

export async function withProfileAssignment<T>(hostId: string, assign: () => Promise<T>): Promise<T> {
  if (importingHosts.has(hostId)) throw new Error("Wait for profile import to finish.");
  pendingAssignments.set(hostId, (pendingAssignments.get(hostId) ?? 0) + 1);
  try {
    return await assign();
  } finally {
    const remaining = pendingAssignments.get(hostId)! - 1;
    if (remaining === 0) pendingAssignments.delete(hostId);
    else pendingAssignments.set(hostId, remaining);
  }
}


/** Writes the requested workspace labels inside the caller's assignment guard. */
export async function assignProfile(handle: WorkspaceHandle, labels: readonly string[], next: string | null): Promise<void> {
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
    await withProfileAssignment(reference.hostId, () => assignProfile(handle, labels, next));
  } finally {
    inFlightAssignments.delete(key);
  }
}
