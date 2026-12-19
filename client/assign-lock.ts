import type { BulkOutcome, Target } from "./bulk-assign";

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
const published = new Map<string, Map<Owner, ReadonlySet<string>>>();
const lastSeen = new Map<string, ReadonlySet<string>>();
const removedAt = new Map<string, number>();
let removals = 0;

/**
 * The profile ids the Profiles screen last saw for the host. Per device, in memory. Only a mounted
 * screen can read the profile settings, so each screen publishes them under its own token and
 * withdraws only its own. The newest list from a remaining screen answers. A run reads this at
 * each workspace's turn: a deletion seen on a screen stops the remaining writes, and once every
 * screen is gone the answer is "unknown" and the remaining workspaces are not written. A removal
 * is also remembered (an id that disappears between two published lists), so Undo can tell a
 * profile that was deleted and created again under the same id from the one it saw. A removal
 * and re-creation that happen entirely while no screen is mounted cannot be seen; that is an
 * accepted limit.
 */
export function publishProfiles(hostId: string, ids: Iterable<string>, owner: Owner = SHARED_OWNER): void {
  const next = new Set(ids);
  const previous = lastSeen.get(hostId);
  if (previous) {
    for (const id of previous) if (!next.has(id)) removedAt.set(`${hostId}\u0000${id}`, ++removals);
  }
  lastSeen.set(hostId, next);
  const owners = published.get(hostId) ?? new Map<Owner, ReadonlySet<string>>();
  owners.delete(owner);
  owners.set(owner, next);
  published.set(hostId, owners);
}

export function withdrawProfiles(hostId: string, owner: Owner = SHARED_OWNER): void {
  const owners = published.get(hostId);
  if (!owners) return;
  owners.delete(owner);
  if (owners.size === 0) published.delete(hostId);
}

/** A marker for "now" in the order of profile removals; pass it back to `profileStatus` as `since`. */
export function profileEpoch(): number {
  return removals;
}

export type ProfileStatus = "present" | "removed" | "unknown";

export function profileStatus(hostId: string, id: string): ProfileStatus {
  const owners = published.get(hostId);
  if (!owners || owners.size === 0) return "unknown";
  return [...owners.values()][owners.size - 1].has(id) ? "present" : "removed";
}

/** True when a screen saw the profile disappear after `since`, even if a profile with that id exists again. */
export function profileRemovedSince(hostId: string, id: string, since: number): boolean {
  return (removedAt.get(`${hostId}\u0000${id}`) ?? 0) > since;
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

export type RunHandle = { progress(done: number): void; end(): void };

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
    end() {
      if (ended) return;
      ended = true;
      update(hostId, { run: null });
    },
  };
}

/** True while an assignment to this profile is running on the host (Remove must wait). */
export function isProfileBusy(hostId: string, profileId: string): boolean {
  const run = getHostState(hostId).run;
  return run?.target.kind === "assign" && run.target.id === profileId;
}

export function resetAssignState(): void {
  chains.clear();
  states.clear();
  published.clear();
  lastSeen.clear();
  removedAt.clear();
  removals = 0;
  for (const listener of [...listeners]) listener();
}
