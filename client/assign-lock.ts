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

const knownProfiles = new Map<string, ReadonlySet<string>>();

/**
 * The profile ids the Profiles screen last saw for the host. Per device, in memory. Only a mounted
 * screen can read the profile settings, so the screen publishes them and withdraws them when it
 * goes away. A run reads this at each workspace's turn: a deletion seen on the screen stops the
 * remaining writes, and once the screen is gone the answer is "unknown" and the remaining
 * workspaces are not written, rather than trusting a list that nothing keeps current.
 */
export function publishProfiles(hostId: string, ids: Iterable<string>): void {
  knownProfiles.set(hostId, new Set(ids));
}

export function withdrawProfiles(hostId: string): void {
  knownProfiles.delete(hostId);
}

export type ProfileStatus = "present" | "removed" | "unknown";

export function profileStatus(hostId: string, id: string): ProfileStatus {
  const ids = knownProfiles.get(hostId);
  if (!ids) return "unknown";
  return ids.has(id) ? "present" : "removed";
}

export type ActiveRun = { target: Target; total: number; done: number };

export type UndoRecord = { label: string; outcomes: readonly BulkOutcome[] };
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
  knownProfiles.clear();
  for (const listener of [...listeners]) listener();
}
