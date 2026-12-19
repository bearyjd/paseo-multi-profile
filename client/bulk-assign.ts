import type { WorkspaceRef } from "@getpaseo/plugin/client";
import { type ResultRecord, type RunHandle, tryBeginRun } from "./assign-lock";
import { assignmentPlan, profileLabel, profileLabelsOf, PROFILE_LABEL_PREFIX } from "../shared/profiles";

/** Bulk profile assignment: pure orchestration with no React. The host is reached only through `Io`. */

/** One workspace in the picker. `key` is the workspace key (unique per host). */
export type Item = {
  key: string;
  ref: WorkspaceRef;
  title: string;
  projectKey: string;
  projectTitle: string;
};

export type Target = { kind: "assign"; id: string } | { kind: "clear" };

export type BulkOutcome = {
  key: string;
  title: string;
  projectTitle: string;
  status: "assigned" | "unchanged" | "failed";
  reason?: string;
};

export type Io = {
  /** The workspace's current labels from the host, or null when it no longer exists. Throws when unreadable. */
  readLabels(item: Item): Promise<string[] | null>;
  write(item: Item, label: string, assigned: boolean): Promise<void>;
  /** The latest profile list, not one captured when the button was pressed. "unknown" when it cannot be read now. */
  profileStatus(id: string): "present" | "removed" | "unknown";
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
  /** Wait before the single retry of a read that failed while verifying. */
  retryDelayMs?: number;
  /** The result to store in the host state in the same update that ends the run, so no render sees the run over and the result missing. */
  settle?(outcomes: BulkOutcome[]): ResultRecord | null;
  /** Refuse to start while a run is active on the host (default). Tests of the lock turn it off. */
  guard?: boolean;
};

export const PROFILES_UNKNOWN = "could not check the profile list; open Profiles and try again";
const COULD_NOT_CONFIRM = "could not confirm the result; check this workspace and try again";

/**
 * Makes every item belong to the target. Per workspace, under the shared lock: read the live
 * labels, write (the new label first, then the removals), then re-read and judge by what the host
 * now holds. A rejected call never decides the outcome, because the host may have applied it
 * before the connection dropped. Nothing is rolled back: a workspace left in a state that is
 * neither the target nor what it had is reported as failed with the labels it now has.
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
        (cause): BulkOutcome => outcome(item, "failed", errorText(cause)),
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

function outcome(item: Item, status: BulkOutcome["status"], reason?: string): BulkOutcome {
  return {
    key: item.key,
    title: item.title,
    projectTitle: item.projectTitle,
    status,
    ...(reason === undefined ? {} : { reason }),
  };
}

async function processOne(item: Item, options: RunOptions): Promise<BulkOutcome> {
  const { io, target } = options;
  const retryDelay = options.retryDelayMs ?? 500;
  const nameOf = options.nameOf ?? ((id: string) => id);
  const fail = (reason: string) => outcome(item, "failed", reason);

  // 1. Live read, inside the lock.
  let live: string[] | null;
  try {
    live = await io.readLabels(item);
  } catch {
    return fail(COULD_NOT_CONFIRM);
  }
  if (live === null) return fail("workspace no longer exists");
  const before = unique(profileLabelsOf(live));
  if (target.kind === "assign") {
    const status = io.profileStatus(target.id);
    if (status === "removed") return fail("profile was removed");
    if (status === "unknown") return fail(PROFILES_UNKNOWN);
  }
  // The workspace carries at most one profile label: the target replaces whatever it had.
  const desired = target.kind === "assign" ? [profileLabel(target.id)] : [];
  const plan = assignmentPlan(live, target.kind === "assign" ? target.id : null);
  if (!plan.add && plan.remove.length === 0) return outcome(item, "unchanged");

  // 2. Writes: the new label first, so a failure part way keeps the workspace in a profile.
  // An assignment stops at its first rejection; a clear keeps removing.
  let firstError: unknown = null;
  const edits = [
    ...(plan.add ? [{ label: plan.add, assigned: true }] : []),
    ...plan.remove.map((label) => ({ label, assigned: false })),
  ];
  for (const edit of edits) {
    try {
      await io.write(item, edit.label, edit.assigned);
      if (edit.assigned && plan.remove.length > 0) {
        // The host can reuse a differently cased catalog entry. Preserve existing membership
        // unless the exact requested label is visible on the workspace.
        const added = await io.readLabels(item);
        if (!added?.includes(edit.label)) {
          throw new Error("the host did not apply the exact target label");
        }
      }
    } catch (cause) {
      firstError ??= cause;
      if (target.kind !== "clear") break;
    }
  }

  // 3. Verify by reading, whatever the writes reported (a lost acknowledgement still applied).
  let read: string[] | null | "unreadable" = "unreadable";
  for (let attempt = 0; attempt < 2 && read === "unreadable"; attempt++) {
    try {
      read = await io.readLabels(item);
    } catch {
      if (attempt === 0) await sleep(retryDelay);
    }
  }
  if (read === "unreadable") return fail(COULD_NOT_CONFIRM);
  if (read === null) return fail("workspace no longer exists");
  const after = unique(profileLabelsOf(read));
  if (sameSeq(after, desired)) return outcome(item, "assigned");
  if (sameSeq(after, before)) return fail(`no change: ${errorText(firstError ?? "")}`);
  const names = after.map((label) => nameOf(label.slice(PROFILE_LABEL_PREFIX.length))).join(", ");
  return fail(`now has ${names || "no profile"}; press again to fix`);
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

/** The footer after a partial failure: counts only the failed workspaces that are still selected and would be retried. */
export const retryFooter = (count: number) =>
  `${count} failed ${plural(count)} still selected. Choose a profile above to try again.`;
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
  /** How many failed workspaces are still selected; the retry footer names that number and goes when it is 0. */
  retryCount = 0,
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
  } else {
    headline =
      f === 0
        ? `Cleared the profile of ${s} ${plural(s)}.`
        : s === 0
          ? `Could not clear the profile of any of the ${total} workspaces.`
          : `Cleared ${s} of ${total} workspaces. ${f} failed.`;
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
    footer: f > 0 && retryCount > 0 ? retryFooter(retryCount) : null,
  };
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

/** Drops keys that are no longer listed, for good: a workspace that disappears and returns is not selected again. */
export function prunePick(pick: PickState, hostId: string, listed: Iterable<string>): PickState {
  const own = forHost(pick, hostId);
  const keys = pruneSelection(own.keys, new Set(listed));
  return keys.size === own.keys.size ? own : pickKeys(hostId, keys);
}

/** After a run the selection is exactly the failed workspaces that are listed now (none when every one succeeded). */
export const selectionAfterRun = (hostId: string, outcomes: readonly BulkOutcome[], listed: Iterable<string>): PickState =>
  pickKeys(hostId, pruneSelection(new Set(retryKeysOf(outcomes)), new Set(listed)));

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

/** The workspaces that failed. */
export const retryKeysOf = (outcomes: readonly BulkOutcome[]): string[] =>
  outcomes.filter((o) => o.status === "failed").map((o) => o.key);

/** How many failed workspaces are still selected, so would be retried by the next press. */
export const retryCount = (outcomes: readonly BulkOutcome[], selected: ReadonlySet<string>): number =>
  retryKeysOf(outcomes).filter((key) => selected.has(key)).length;

/** The Select/Done row stays while select mode is on, even with no workspaces listed, so it can be left. */
export const headerVisible = (listedCount: number, selectMode: boolean): boolean => listedCount > 0 || selectMode;
