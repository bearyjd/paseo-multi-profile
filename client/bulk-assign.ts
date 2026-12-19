import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { type ResultRecord, type RunHandle, type UndoRecord, tryBeginRun } from "./assign-lock";
import {
  assignmentPlan,
  profileLabel,
  profileLabelsOf,
  PROFILE_LABEL_PREFIX,
} from "../shared/profiles";

/** Bulk profile assignment: pure orchestration with no React. The host is reached only through `Io`. */

/** One workspace in the picker. `key` is the workspace key (unique per host). */
export type Item = {
  key: string;
  ref: WorkspaceRef;
  title: string;
  projectKey: string;
  projectTitle: string;
};

/** `restore` puts exact label sets back (Undo). `expected` is what the earlier run left behind. */
export type Target =
  | {
      kind: "assign";
      id: string;
      /** Profile change count when the press happened; a profile removed or created after that is not assigned to. */
      since?: number;
    }
  | { kind: "clear" }
  | {
      kind: "restore";
      entries: Readonly<Record<string, { labels: readonly string[]; expected: readonly string[] }>>;
      /** Profile change count when the run being undone started; a profile removed or created after that is not restored. */
      since?: number;
    };

export type BulkOutcome = {
  key: string;
  title: string;
  projectTitle: string;
  status: "assigned" | "unchanged" | "failed";
  reason?: string;
  /** Profile labels read live just before the first write. */
  before: string[];
  /** Profile labels observed last; null when the workspace could not be read. */
  after: string[] | null;
  item: Item;
  /** True when the final labels include changes by someone else, so Undo must not touch this workspace. */
  noUndo?: boolean;
};

export type Io = {
  /** The workspace's current labels from the host, or null when it no longer exists. Throws when unreadable. */
  readLabels(item: Item): Promise<string[] | null>;
  write(item: Item, label: string, assigned: boolean): Promise<void>;
  /** The latest profile list, not one captured when the button was pressed. "unknown" when it cannot be read now. */
  profileStatus(id: string): "present" | "removed" | "unknown";
  /** True when the profile appeared or disappeared after the marker `since` (see `profileEpoch`): the id may now be another profile. */
  profileChangedSince?(id: string, since: number): boolean;
  /** True while the profile is being removed, so a restoring add must not bring its label back. */
  profileRemoving?(id: string): boolean;
  lock<T>(key: string, fn: () => Promise<T>): Promise<T>;
};

export const BULK_CONCURRENCY = 4;

// ---- selection (sets of workspace keys; callers never mutate) ----

export function toggleKey(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(key)) next.add(key);
  return next;
}

const inProject = (items: readonly Item[], projectKey: string) =>
  items.filter((item) => item.projectKey === projectKey);

export function projectFullySelected(selected: ReadonlySet<string>, items: readonly Item[], projectKey: string): boolean {
  const own = inProject(items, projectKey);
  return own.length > 0 && own.every((item) => selected.has(item.key));
}

export function selectProject(selected: ReadonlySet<string>, items: readonly Item[], projectKey: string): Set<string> {
  const next = new Set(selected);
  for (const item of inProject(items, projectKey)) next.add(item.key);
  return next;
}

export function clearProject(selected: ReadonlySet<string>, items: readonly Item[], projectKey: string): Set<string> {
  const next = new Set(selected);
  for (const item of inProject(items, projectKey)) next.delete(item.key);
  return next;
}

export function toggleProject(selected: ReadonlySet<string>, items: readonly Item[], projectKey: string): Set<string> {
  return projectFullySelected(selected, items, projectKey)
    ? clearProject(selected, items, projectKey)
    : selectProject(selected, items, projectKey);
}

export function pruneSelection(selected: ReadonlySet<string>, listed: Iterable<string>): Set<string> {
  const keep = new Set(listed);
  return new Set([...selected].filter((key) => keep.has(key)));
}

// ---- the runner ----

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((value) => right.has(value));
};

const sameSeq = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value, i) => value === b[i]);

const unique = (labels: readonly string[]) => [...new Set(labels)];
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).trim() || "unknown error";
const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

export type RunOptions = {
  hostId: string;
  items: readonly Item[];
  target: Target;
  io: Io;
  concurrency?: number;
  onProgress?(done: number, total: number): void;
  /** Profile name for messages that name observed profiles; defaults to the id. */
  nameOf?(id: string): string;
  /** Wait before the single retry of a read that failed while settling. */
  retryDelayMs?: number;
  /** What to store in the host state in the same update that ends the run, so no render sees the run over and the result missing. */
  settle?(outcomes: BulkOutcome[]): { result?: ResultRecord | null; undo?: UndoRecord | null };
  /** Refuse to start while a run is active on the host (default). Tests of the lock turn it off. */
  guard?: boolean;
};

export const PROFILES_UNKNOWN = "could not check the profile list; open Profiles and try again";
const PROFILE_CHANGED = "profile was removed or created again";
const COULD_NOT_CONFIRM = "could not confirm the result; check this workspace and try again";

/**
 * Makes every item belong to the target. Per workspace, under the shared lock: read the live
 * labels, write, then re-read and judge by what the host now holds. A rejected call never decides
 * the outcome, because the host may have applied it before the connection dropped.
 * Returns null when another run is active on the host.
 */
export async function runBulkAssign(options: RunOptions): Promise<BulkOutcome[] | null> {
  const { hostId, items, target, io, onProgress } = options;
  let handle: RunHandle | null = null;
  if (options.guard !== false) {
    handle = tryBeginRun(hostId, target, items.length);
    if (!handle) return null;
  }
  const outcomes: BulkOutcome[] = new Array(items.length);
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      const item = items[index];
      outcomes[index] = await io.lock(item.key, () => processOne(item, options)).catch(
        (cause): BulkOutcome => failed(item, [], null, errorText(cause)),
      );
      done++;
      handle?.progress(done);
      onProgress?.(done, items.length);
    }
  };
  try {
    const width = Math.max(1, Math.min(options.concurrency ?? BULK_CONCURRENCY, items.length));
    await Promise.all(Array.from({ length: width }, worker));
  } catch (cause) {
    handle?.end();
    throw cause;
  }
  handle?.end(options.settle?.(outcomes));
  return outcomes;
}

function failed(item: Item, before: string[], after: string[] | null, reason: string, noUndo = false): BulkOutcome {
  return {
    key: item.key,
    title: item.title,
    projectTitle: item.projectTitle,
    status: "failed",
    reason,
    before,
    after,
    item,
    ...(noUndo ? { noUndo: true } : {}),
  };
}

function succeeded(item: Item, status: "assigned" | "unchanged", before: string[], after: string[], noUndo = false): BulkOutcome {
  return {
    key: item.key,
    title: item.title,
    projectTitle: item.projectTitle,
    status,
    before,
    after,
    item,
    ...(noUndo ? { noUndo: true } : {}),
  };
}

/** The profile labels the workspace must end with, and the edits to get there from `live`. */
function desiredFor(target: Target, item: Item): { desired: string[]; expected: readonly string[] | null } {
  if (target.kind === "assign") return { desired: [profileLabel(target.id)], expected: null };
  if (target.kind === "clear") return { desired: [], expected: null };
  const entry = target.entries[item.key];
  return { desired: unique(entry?.labels ?? []), expected: entry?.expected ?? [] };
}

function planFor(target: Target, live: readonly string[], desired: readonly string[]): { add: string[]; remove: string[] } {
  if (target.kind === "assign") {
    const plan = assignmentPlan(live, target.id);
    return { add: plan.add ? [plan.add] : [], remove: plan.remove };
  }
  if (target.kind === "clear") return { add: [], remove: assignmentPlan(live, null).remove };
  // Restore the exact sequence: the first profile label is the workspace's profile, so labels
  // past the first mismatch are removed and put back in order.
  const current = unique(profileLabelsOf(live));
  let keep = 0;
  while (keep < current.length && keep < desired.length && current[keep] === desired[keep]) keep++;
  return { add: desired.slice(keep), remove: current.slice(keep) };
}

async function processOne(item: Item, options: RunOptions): Promise<BulkOutcome> {
  const { io, target } = options;
  const retryDelay = options.retryDelayMs ?? 500;
  const nameOf = options.nameOf ?? ((id: string) => id);
  const names = (labels: readonly string[]) =>
    labels.map((label) => nameOf(label.slice(PROFILE_LABEL_PREFIX.length))).join(", ");

  // 1. Live read, inside the lock.
  let live: string[] | null;
  try {
    live = await io.readLabels(item);
  } catch {
    return failed(item, [], null, COULD_NOT_CONFIRM);
  }
  if (live === null) return failed(item, [], null, "workspace no longer exists");
  const before = unique(profileLabelsOf(live));
  if (target.kind === "assign") {
    const status = io.profileStatus(target.id);
    if (status === "removed") return failed(item, before, before, "profile was removed");
    if (status === "unknown") return failed(item, before, before, PROFILES_UNKNOWN);
    // The id may now mean another profile, deleted and created again with other settings.
    if (target.since !== undefined && io.profileChangedSince?.(target.id, target.since)) {
      return failed(item, before, before, PROFILE_CHANGED);
    }
  }
  const { desired, expected } = desiredFor(target, item);
  if (expected && !sameSeq(before, expected)) {
    return failed(item, before, before, "changed since; left as is");
  }
  const plan = planFor(target, live, desired);
  // A restoring add must not point at a profile that was removed or created (maybe under a reused
  // id) since the run. A label whose profile was already gone before the run is restored as it was.
  const since = target.kind === "clear" ? undefined : target.since;
  const addBlock = (label: string): string | null => {
    const id = label.slice(PROFILE_LABEL_PREFIX.length);
    if (io.profileRemoving?.(id)) return "profile is being removed";
    if (since !== undefined && io.profileChangedSince?.(id, since)) return PROFILE_CHANGED;
    return null;
  };
  if (target.kind === "restore") {
    // Undo needs a readable profile list, so it does not carry on unattended once the screen is gone.
    for (const label of [...plan.add, ...plan.remove]) {
      if (io.profileStatus(label.slice(PROFILE_LABEL_PREFIX.length)) === "unknown") return failed(item, before, before, PROFILES_UNKNOWN);
    }
    for (const label of plan.add) {
      const block = addBlock(label);
      if (block) return failed(item, before, before, block);
    }
  }
  if (plan.add.length === 0 && plan.remove.length === 0) return succeeded(item, "unchanged", before, before);

  // 2. Writes: adds first. An assignment stops at its first rejection; a clear keeps removing.
  let firstError: unknown = null;
  const adds = plan.add.map((label) => ({ label, assigned: true }));
  const removes = plan.remove.map((label) => ({ label, assigned: false }));
  // A label that must be put back in order is removed before it is added again. The adds that come
  // before the first such label go first, so the workspace is never left with no profile at all.
  const lead = plan.add.findIndex((label) => plan.remove.includes(label));
  const split = lead < 0 ? adds.length : lead;
  const edits = [...adds.slice(0, split), ...removes, ...adds.slice(split)];
  const attemptedAdds = new Set<string>();
  const attemptedRemoves = new Set<string>();
  for (const edit of edits) {
    // The profile may have been removed or created again while earlier edits were written.
    const block = target.kind === "restore" && edit.assigned ? addBlock(edit.label) : null;
    if (block) {
      firstError ??= new Error(block);
      break;
    }
    (edit.assigned ? attemptedAdds : attemptedRemoves).add(edit.label);
    try {
      await io.write(item, edit.label, edit.assigned);
    } catch (cause) {
      firstError ??= cause;
      if (target.kind !== "clear") break;
    }
  }

  // 3. Verify by reading, only when every write resolved.
  if (firstError === null) {
    try {
      const after = await io.readLabels(item);
      if (after === null) return failed(item, before, null, "workspace no longer exists");
      const profiles = unique(profileLabelsOf(after));
      if (sameSeq(profiles, desired)) return succeeded(item, "assigned", before, profiles);
    } catch {
      // Fall through to settle, which retries the read.
    }
  }

  // 4. Settle: observe what the host holds, then repair toward `before` when that is safe.
  const read = async (): Promise<string[] | null | "unreadable"> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await io.readLabels(item);
      } catch {
        if (attempt === 0) await sleep(retryDelay);
      }
    }
    return "unreadable";
  };
  const reasonText = firstError === null ? "unknown error" : errorText(firstError);
  const observedOnce = await read();
  if (observedOnce === "unreadable") return failed(item, before, null, COULD_NOT_CONFIRM);
  if (observedOnce === null) return failed(item, before, null, "workspace no longer exists");
  const observed = unique(profileLabelsOf(observedOnce));
  // A label that is gone although this run never tried to remove it, or present although this run
  // never tried to add it, is another device's doing; the run still succeeded, but Undo must not
  // touch that workspace.
  const changedElsewhere = (labels: readonly string[]) =>
    before.some((label) => !labels.includes(label) && !attemptedRemoves.has(label)) ||
    labels.some((label) => !before.includes(label) && !attemptedAdds.has(label));
  if (sameSeq(observed, desired)) return succeeded(item, "assigned", before, observed, changedElsewhere(observed));

  const addedTarget = desired.some((label) => observed.includes(label) && !before.includes(label));
  let finalLabels = observed;
  if (target.kind !== "clear") {
    // Put back what this run tried to take away, then remove only what this run tried to add.
    // Labels another device added or removed are never touched, and a failed restoring add stops
    // the removals so the workspace is not left with fewer profiles than it started with.
    const ours = desired.filter((label) => !before.includes(label) && attemptedAdds.has(label));
    const restoreAdds = before.filter((label) => attemptedRemoves.has(label) && !observed.includes(label));
    const restoreRemoves = observed.filter((label) => ours.includes(label));
    // A restored label lands last. The first profile label is the workspace's profile, so when
    // that would put the surviving labels in another order, nothing is written and the result is
    // reported as it stands.
    const landed = [...observed.filter((label) => !restoreRemoves.includes(label)), ...restoreAdds];
    const orderKept = sameSeq(
      landed.filter((label) => before.includes(label)),
      before.filter((label) => landed.includes(label)),
    );
    // The profile may have been removed or created again since; a rollback must not bring its label back.
    const writes = orderKept && !restoreAdds.some((label) => addBlock(label) || io.profileStatus(label.slice(PROFILE_LABEL_PREFIX.length)) === "unknown");
    for (const [label, assigned] of writes
      ? [
          ...restoreAdds.map((label) => [label, true] as const),
          ...restoreRemoves.map((label) => [label, false] as const),
        ]
      : []) {
      try {
        await io.write(item, label, assigned);
      } catch {
        // The re-read below decides what state this left behind.
        break;
      }
    }
    const again = await read();
    if (again === "unreadable") return failed(item, before, null, COULD_NOT_CONFIRM);
    if (again === null) return failed(item, before, null, "workspace no longer exists");
    finalLabels = unique(profileLabelsOf(again));
    if (sameSeq(finalLabels, desired)) return succeeded(item, "assigned", before, finalLabels, changedElsewhere(finalLabels));
  }

  if (sameSeq(finalLabels, before)) {
    return failed(item, before, finalLabels, addedTarget ? "change undone" : `no change: ${reasonText}`);
  }
  // Anything here that this run did not add or take away was done by another device.
  const foreign = finalLabels.filter((label) => !before.includes(label) && !attemptedAdds.has(label));
  const lostElsewhere = before.filter((label) => !finalLabels.includes(label) && !attemptedRemoves.has(label));
  if (foreign.length > 0 || lostElsewhere.length > 0) {
    return failed(item, before, finalLabels, "another device changed this workspace; press again", true);
  }
  return failed(item, before, finalLabels, `now has ${names(finalLabels)}; press again to fix`);
}

// ---- messages ----

const plural = (n: number) => (n === 1 ? "workspace" : "workspaces");

/** `<project> / <title>`, with an ordinal when two entries would otherwise read the same. */
export function identities(outcomes: readonly { projectTitle: string; title: string }[]): string[] {
  const base = outcomes.map((o) => `${o.projectTitle} / ${o.title}`);
  const total = new Map<string, number>();
  for (const text of base) total.set(text, (total.get(text) ?? 0) + 1);
  const seen = new Map<string, number>();
  return base.map((text) => {
    if ((total.get(text) ?? 0) < 2) return text;
    const n = (seen.get(text) ?? 0) + 1;
    seen.set(text, n);
    return `${text} (${n})`;
  });
}

/** Profile names for chips and messages; two profiles with one name get ` (<id>)` appended. */
export function profileDisplayNames(profiles: readonly { id: string; name: string }[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const profile of profiles) counts.set(profile.name, (counts.get(profile.name) ?? 0) + 1);
  return new Map(
    profiles.map((profile) => [profile.id, (counts.get(profile.name) ?? 0) > 1 ? `${profile.name} (${profile.id})` : profile.name]),
  );
}

export const RETRY_FOOTER = "Failed workspaces are still selected. Choose a profile above to try again.";
export const failedHeading = (retrySelected: boolean) => (retrySelected ? "Failed, still selected" : "Failed");
export const SUCCEEDED_LIMIT = 10;
export const FAILED_LIMIT = 5;

export type BulkSummary = {
  headline: string;
  /** The "already had" line, or null. */
  already: string | null;
  succeeded: string[];
  failed: string[];
  failedTotal: number;
  footer: string | null;
};

/** The exact copy shown after a run. `profileName` is the name captured when the button was pressed. */
export function summarizeBulk(
  outcomes: readonly BulkOutcome[],
  target: Target,
  profileName: string,
  expanded: boolean,
  /** False once the user no longer has the failed workspaces selected; the retry footer then goes. */
  retrySelected = true,
): BulkSummary {
  const names = identities(outcomes);
  const total = outcomes.length;
  const good = outcomes.map((o, i) => ({ o, name: names[i] })).filter(({ o }) => o.status !== "failed");
  const bad = outcomes.map((o, i) => ({ o, name: names[i] })).filter(({ o }) => o.status === "failed");
  const unchanged = outcomes.filter((o) => o.status === "unchanged").length;
  const s = good.length;
  const f = bad.length;

  let headline: string;
  if (target.kind === "assign") {
    headline =
      f === 0
        ? `Assigned ${s} ${plural(s)} to ${profileName}.`
        : s === 0
          ? `Could not assign any of the ${total} workspaces to ${profileName}.`
          : `Assigned ${s} of ${total} workspaces to ${profileName}. ${f} failed.`;
  } else if (target.kind === "clear") {
    headline =
      f === 0
        ? `Cleared the profile of ${s} ${plural(s)}.`
        : s === 0
          ? `Could not clear the profile of any of the ${total} workspaces.`
          : `Cleared ${s} of ${total} workspaces. ${f} failed.`;
  } else {
    headline =
      f === 0
        ? `Restored ${s} ${plural(s)}.`
        : s === 0
          ? `Could not restore any of the ${total} workspaces.`
          : `Restored ${s} of ${total} workspaces. ${f} failed.`;
  }
  const already =
    unchanged === 0
      ? null
      : target.kind === "clear"
        ? `${unchanged} already had no profile.`
        : `${unchanged} already had this profile.`;
  const succeededLines = good.slice(0, SUCCEEDED_LIMIT).map(({ name }) => name);
  if (good.length > SUCCEEDED_LIMIT) succeededLines.push(`and ${good.length - SUCCEEDED_LIMIT} more`);
  const shown = expanded ? bad : bad.slice(0, FAILED_LIMIT);
  const failedLines = shown.map(({ o, name }) => {
    const reason = o.reason ?? "unknown error";
    return `${reason.startsWith("now has ") ? "! " : ""}${name} - ${reason}`;
  });
  return {
    headline,
    already,
    succeeded: succeededLines,
    failed: failedLines,
    failedTotal: f,
    footer: f > 0 && target.kind !== "restore" && retrySelected ? RETRY_FOOTER : null,
  };
}

/**
 * The Undo run for a finished run: every workspace whose profile labels it changed, put back to
 * the labels it had. That includes a failed workspace that was left changed (for example one
 * label of a clear removed and the other rejected), whenever its final labels are known.
 */
export function undoPlan(outcomes: readonly BulkOutcome[]): { items: Item[]; target: Target } {
  const changed = outcomes.filter((o) => !o.noUndo && o.after !== null && !sameSet(o.after, o.before));
  const entries: Record<string, { labels: string[]; expected: string[] }> = {};
  for (const o of changed) entries[o.key] = { labels: o.before, expected: o.after ?? [] };
  return { items: changed.map((o) => o.item), target: { kind: "restore", entries } };
}

/** What Done does: nothing while a run is active, ask first when an Undo record would be lost, else leave. */
export function doneAction(state: { running: boolean; hasUndo: boolean }, confirmed: boolean): "blocked" | "confirm" | "leave" {
  if (state.running) return "blocked";
  if (state.hasUndo && !confirmed) return "confirm";
  return "leave";
}

/** How the workspace's profile reads in select mode. `known` maps profile id to display name. */
export function currentProfileText(labels: readonly string[], known: ReadonlyMap<string, string>): string {
  const names = profileLabelsOf(labels)
    .map((label) => label.slice(PROFILE_LABEL_PREFIX.length))
    .filter((id) => known.has(id));
  if (names.length === 0) return "No profile";
  const first = known.get(names[0]) ?? names[0];
  return names.length > 1 ? `${first} (${names.length} labels)` : first;
}

// ---- screen decisions kept pure so they can be tested without rendering ----

/**
 * The picker's selection for one host, with the Clear confirmation that was opened for it. Every
 * change of the selection closes the confirmation, so it can never apply to a selection it was
 * not opened for (also not when the same workspace is deselected and selected again).
 */
export type PickState = { hostId: string; keys: ReadonlySet<string>; confirmClear: boolean };

export const emptyPick = (hostId: string): PickState => ({ hostId, keys: new Set(), confirmClear: false });

/** A pick from another host counts as empty. */
const forHost = (pick: PickState, hostId: string): PickState => (pick.hostId === hostId ? pick : emptyPick(hostId));

export const pickKeys = (hostId: string, keys: ReadonlySet<string>): PickState => ({ hostId, keys, confirmClear: false });

export const openClearConfirm = (pick: PickState, hostId: string, open: boolean): PickState => ({
  ...forHost(pick, hostId),
  confirmClear: open,
});

/**
 * Drops keys that are no longer listed, for good: a workspace that disappears and returns is not
 * selected again. While `loading` (no list has arrived yet on this screen) an empty list is not
 * pruned, so a retry selection survives until the list shows up; once a list has been seen, an
 * empty one is real.
 */
export function prunePick(pick: PickState, hostId: string, listed: Iterable<string>, loading = false): PickState {
  const own = forHost(pick, hostId);
  const keep = new Set(listed);
  if (loading && keep.size === 0) return own;
  const keys = pruneSelection(own.keys, keep);
  return keys.size === own.keys.size ? own : pickKeys(hostId, keys);
}

/** After a run the selection is exactly the failed workspaces (none when every one succeeded); select mode opens for a retry. */
export function adoptResult(
  hostId: string,
  result: { retryKeys: readonly string[] } | null,
  listed: Iterable<string>,
  loading = false,
  /** Results whose selection the user already changed; they are not adopted again (for example after a remount). */
  dismissed?: { has(result: object): boolean },
): { pick: PickState; selectMode: boolean } | null {
  if (!result || dismissed?.has(result)) return null;
  // A workspace that is not listed (it vanished during the run) is not selected, or it would come back selected.
  const pick = prunePick(pickKeys(hostId, new Set(result.retryKeys)), hostId, listed, loading);
  return { pick, selectMode: result.retryKeys.length > 0 };
}

/** The discard confirmation belongs to the undo record that was current when it opened. */
export const discardIsActive = (confirmedFor: object | null, undo: object | null): boolean =>
  confirmedFor !== null && confirmedFor === undo;

/** True when a profile that was in `previous` is gone from `next` (ids joined as the screen keeps them). */
export function profileDisappeared(previous: readonly string[] | null, next: readonly string[] | null): boolean {
  if (!previous || !next) return false;
  return previous.some((id) => !next.includes(id));
}

/** Workspace key to its labels in workspace order, from groups keyed `<key>\u0000<index>\u0000<label>` (see `labelGroupKeys`). */
export function labelsByWorkspace(groups: readonly { key: string; items: readonly { hostId: string; key: string }[] }[], hostId: string): Map<string, string[]> {
  const indexed = new Map<string, { index: number; label: string }[]>();
  for (const group of groups) {
    const [, index, label] = group.key.split("\u0000");
    for (const reference of group.items) {
      if (reference.hostId !== hostId) continue;
      indexed.set(reference.key, [...(indexed.get(reference.key) ?? []), { index: Number(index), label }]);
    }
  }
  return new Map([...indexed].map(([key, list]) => [key, list.sort((a, b) => a.index - b.index).map((entry) => entry.label)]));
}

type LabelGroup<R extends { hostId: string }> = { key: string; items: readonly R[] };

/** The workspaces of one host that carry `label`: profile ids are per host, so other hosts' workspaces never count. */
export const carriersOf = <R extends { hostId: string }>(groups: readonly LabelGroup<R>[], hostId: string, label: string): R[] =>
  groups.filter((group) => group.key === label).flatMap((group) => group.items.filter((reference) => reference.hostId === hostId));

/** The labels that at least one workspace of the host carries. */
export const labelsOnHost = <R extends { hostId: string }>(groups: readonly LabelGroup<R>[], hostId: string): string[] =>
  groups.filter((group) => group.items.some((reference) => reference.hostId === hostId)).map((group) => group.key);

/** `groupBy` keys that keep each workspace's label order: one group per label, named by workspace, position and label. */
export const labelGroupKeys = (key: string, labels: readonly string[]): string[] =>
  labels.map((label, index) => `${key}\u0000${index}\u0000${label}`);

/** Where focus goes when a run starts and when it ends. */
export function focusAfterRun(state: {
  selectedCount: number;
  profileCount: number;
  /** The run was a Clear, whose confirmation was opened from the Clear profile chip. */
  cleared?: boolean;
}): "first-profile" | "clear-profile" | "summary" {
  if (state.selectedCount === 0) return "summary";
  if (state.cleared) return "clear-profile";
  return state.profileCount > 0 ? "first-profile" : "clear-profile";
}

/** The target of a press and the profile name read at that moment, not when the run finishes. */
export function pressTarget(
  press: { kind: "assign"; id: string } | { kind: "clear" },
  names: ReadonlyMap<string, string>,
): { target: Target; profileName: string } {
  return press.kind === "assign"
    ? { target: { kind: "assign", id: press.id }, profileName: names.get(press.id) ?? press.id }
    : { target: { kind: "clear" }, profileName: "" };
}

type HostScoped = { hostId: string };

/** Keeps only one host's workspaces, before any grouping, so keys that collide across hosts cannot mix. */
export const onHost =
  (hostId: string) =>
  <T extends HostScoped>(workspace: T): boolean =>
    workspace.hostId === hostId;

/** Picker sections from project groups of one host's workspaces. `titleOf` gives a workspace's title. */
export function buildSections(
  hostId: string,
  groups: readonly { key: string; title: string | null; items: readonly (WorkspaceRef & { hostId: string })[] }[],
  titleOf: (reference: WorkspaceRef) => string,
): { key: string; title: string; items: Item[] }[] {
  return groups
    .map((group) => ({
      key: group.key,
      title: group.title ?? group.key,
      items: group.items
        .filter((reference) => reference.hostId === hostId)
        .map(
          (reference): Item => ({
            key: reference.key,
            ref: reference,
            title: titleOf(reference),
            projectKey: group.key,
            projectTitle: group.title ?? group.key,
          }),
        ),
    }))
    .filter((section) => section.items.length > 0);
}

/** The workspaces a result leaves selected for a retry. */
export const retryKeysOf = (outcomes: readonly BulkOutcome[]): string[] =>
  outcomes.filter((outcome) => outcome.status === "failed").map((outcome) => outcome.key);

/** The Select/Done row stays while select mode is on, even with no workspaces listed, so it can be left. */
export const headerVisible = (listedCount: number, selectMode: boolean): boolean => listedCount > 0 || selectMode;
