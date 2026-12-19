import type { BulkOutcome, Target } from "./bulk-assign";
import { profileLabel } from "../shared/profiles";

/**
 * Coordination for profile assignment, shared by the Profiles screen, the sidebar and Undo.
 * Everything here is in memory, per device and per app session, and keyed by host id: profile
 * ids and workspace keys mean different things on different hosts. Nothing is persisted.
 */

const chains = new Map<string, Promise<unknown>>();

/** Runs `fn` after every earlier call for the same workspace on the same host has finished. */
export function lock<T>(hostId: string, key: string, fn: () => Promise<T>): Promise<T> {
  const id = `${hostId}\u0000${key}`;
  const previous = chains.get(id) ?? Promise.resolve();
  const result = previous.then(fn, fn);
  const tail = result.then(
    () => undefined,
    () => undefined,
  );
  chains.set(id, tail);
  void tail.then(() => {
    if (chains.get(id) === tail) chains.delete(id);
  });
  return result;
}

/** Who published a profile list: each mounted screen has its own token, so one closing cannot withdraw another's list. */
export type Owner = object;
const SHARED_OWNER: Owner = {};
const mounted = new Map<string, Set<Owner>>();
const lastSeen = new Map<string, ReadonlySet<string>>();
const changedAt = new Map<string, number>();
const removing = new Set<string>();
let changes = 0;

/**
 * The profile ids the Profiles screen last saw for the host. Per device, in memory. Only a mounted
 * screen can read the profile settings, so each screen publishes them under its own token and
 * withdraws only its own. The newest list published answers for as long as any screen remains, so
 * a screen that saw a deletion and closed cannot be undone by an older screen's stale list; once
 * every screen is gone the answer is "unknown" and the remaining workspaces are not written. An id
 * that appears or disappears between two published lists is remembered, so Undo can tell a profile
 * that was deleted or created again under the same id from the one it saw. A change that happens
 * entirely while no screen is mounted cannot be seen; that is an accepted limit.
 */
export function publishProfiles(hostId: string, ids: Iterable<string>, owner: Owner = SHARED_OWNER): void {
  const next = new Set(ids);
  const previous = lastSeen.get(hostId);
  if (previous) {
    for (const id of previous) if (!next.has(id)) changedAt.set(`${hostId}\u0000${id}`, ++changes);
    for (const id of next) if (!previous.has(id)) changedAt.set(`${hostId}\u0000${id}`, ++changes);
  }
  lastSeen.set(hostId, next);
  const owners = mounted.get(hostId) ?? new Set<Owner>();
  owners.add(owner);
  mounted.set(hostId, owners);
}

export function withdrawProfiles(hostId: string, owner: Owner = SHARED_OWNER): void {
  const owners = mounted.get(hostId);
  if (!owners) return;
  owners.delete(owner);
  if (owners.size === 0) mounted.delete(hostId);
}

/** A marker for "now" in the order of profile changes; pass it back to `profileChangedSince` as `since`. */
export function profileEpoch(): number {
  return changes;
}

/**
 * Marks a profile as being removed, so assignments to it stop before the settings save finishes
 * and cannot add a label the cleanup will not see. Call the returned function when the removal
 * is over, whether it succeeded or not.
 */
export function beginRemoval(hostId: string, id: string): () => void {
  const key = `${hostId}\u0000${id}`;
  removing.add(key);
  return () => void removing.delete(key);
}

/** True from the press of Remove until its cleanup ends. */
export function isRemoving(hostId: string, id: string): boolean {
  return removing.has(`${hostId}\u0000${id}`);
}

export type ProfileStatus = "present" | "removed" | "unknown";

export function profileStatus(hostId: string, id: string): ProfileStatus {
  if (isRemoving(hostId, id)) return "removed";
  if (!mounted.get(hostId)?.size) return "unknown";
  return lastSeen.get(hostId)?.has(id) ? "present" : "removed";
}

/** True when a screen saw the profile appear or disappear after `since`, so an id may now mean another profile. */
export function profileChangedSince(hostId: string, id: string, since: number): boolean {
  return (changedAt.get(`${hostId}\u0000${id}`) ?? 0) > since;
}

export type ActiveRun = { target: Target; total: number; done: number };

export type UndoRecord = { label: string; outcomes: readonly BulkOutcome[]; /** `profileEpoch()` when the run started. */ epoch?: number };
export type ResultRecord = {
  target: Target;
  profileName: string;
  outcomes: readonly BulkOutcome[];
  /** Workspace keys that failed and stay selected for a retry. */
  retryKeys: readonly string[];
};

/** What the screen shows for one host: the running assignment, the last result and the undo record. */
export type HostState = {
  readonly run: ActiveRun | null;
  readonly result: ResultRecord | null;
  readonly undo: UndoRecord | null;
};

/** Results whose retry selection the user already changed, so a screen opened later does not select it again. */
export const dismissedResults = new WeakSet<object>();

const EMPTY: HostState = { run: null, result: null, undo: null };
const states = new Map<string, HostState>();
const listeners = new Set<() => void>();

function update(hostId: string, patch: Partial<HostState>): void {
  states.set(hostId, { ...(states.get(hostId) ?? EMPTY), ...patch });
  for (const listener of [...listeners]) listener();
}

export function getHostState(hostId: string): HostState {
  return states.get(hostId) ?? EMPTY;
}

/** For `useSyncExternalStore`. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setSession(hostId: string, patch: { result?: ResultRecord | null; undo?: UndoRecord | null }): void {
  update(hostId, patch);
}

export type RunHandle = { progress(done: number): void; end(patch?: { result?: ResultRecord | null; undo?: UndoRecord | null }): void };

/** Starts a run on the host, or returns null when one is already active there. */
export function tryBeginRun(hostId: string, target: Target, total: number): RunHandle | null {
  if (getHostState(hostId).run) return null;
  update(hostId, { run: { target, total, done: 0 } });
  let ended = false;
  return {
    progress(done) {
      const run = getHostState(hostId).run;
      if (!ended && run) update(hostId, { run: { ...run, done } });
    },
    end(patch) {
      if (ended) return;
      ended = true;
      update(hostId, { ...patch, run: null });
    },
  };
}

/** True while an assignment to this profile, or an Undo that puts its label back, is running on the host (Remove must wait). */
export function isProfileBusy(hostId: string, profileId: string): boolean {
  const target = getHostState(hostId).run?.target;
  if (target?.kind === "assign") return target.id === profileId;
  if (target?.kind === "restore") {
    const label = profileLabel(profileId);
    return Object.values(target.entries).some((entry) => entry.labels.includes(label));
  }
  return false;
}

export function resetAssignState(): void {
  chains.clear();
  states.clear();
  mounted.clear();
  lastSeen.clear();
  changedAt.clear();
  removing.clear();
  changes = 0;
  for (const listener of [...listeners]) listener();
}
