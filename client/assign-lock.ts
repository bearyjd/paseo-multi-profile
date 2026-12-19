import type { BulkOutcome, Target } from "./bulk-assign";

/**
 * Coordination for profile assignment, shared by the Profiles screen and the sidebar.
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
const removing = new Set<string>();
const removalEpochs = new Map<string, number>();

/**
 * The profile ids the Profiles screen last saw for the host. Per device, in memory. Only a mounted
 * screen can read the profile settings, so each screen publishes them under its own token and
 * withdraws only its own. The newest list published answers for as long as any screen remains, so
 * a screen that saw a deletion and closed cannot be undone by an older screen's stale list; once
 * every screen is gone the answer is "unknown" and the remaining workspaces are not written.
 */
export function publishProfiles(hostId: string, ids: Iterable<string>, owner: Owner = SHARED_OWNER): void {
  lastSeen.set(hostId, new Set(ids));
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

/**
 * Marks a profile as being removed, so assignments to it stop before the settings save finishes
 * and cannot add a label the cleanup will not see. Call the returned function when the removal
 * is over, whether it succeeded or not.
 */
export function beginRemoval(hostId: string, id: string): (() => void) | null {
  const key = `${hostId}\u0000${id}`;
  if (removing.has(key)) return null;
  removalEpochs.set(key, (removalEpochs.get(key) ?? 0) + 1);
  removing.add(key);
  return () => void removing.delete(key);
}

/** Identifies a removal that started while an assignment was queued. */
export function removalEpoch(hostId: string, id: string): number {
  return removalEpochs.get(`${hostId}\u0000${id}`) ?? 0;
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

export type ActiveRun = { target: Target; total: number; done: number };

export type ResultRecord = {
  target: Target;
  profileName: string;
  outcomes: readonly BulkOutcome[];
};

/** What the screen shows for one host: the running assignment and the last result. */
export type HostState = {
  readonly run: ActiveRun | null;
  readonly result: ResultRecord | null;
};

const EMPTY: HostState = { run: null, result: null };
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

export function setSession(hostId: string, patch: { result?: ResultRecord | null }): void {
  update(hostId, patch);
}

export type RunHandle = { progress(done: number): void; end(result?: ResultRecord | null): void };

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
    end(result) {
      if (ended) return;
      ended = true;
      update(hostId, result === undefined ? { run: null } : { result, run: null });
    },
  };
}

/** True while an assignment to this profile is running on the host (Remove must wait). */
export function isProfileBusy(hostId: string, profileId: string): boolean {
  const target = getHostState(hostId).run?.target;
  return target?.kind === "assign" && target.id === profileId;
}

export function resetAssignState(): void {
  chains.clear();
  states.clear();
  mounted.clear();
  lastSeen.clear();
  removing.clear();
  removalEpochs.clear();
  for (const listener of [...listeners]) listener();
}
