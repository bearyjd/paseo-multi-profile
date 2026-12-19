import {
  type PluginScreenProps,
  type WorkspaceRef,
  usePaseo,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  type BulkOutcome,
  type Item,
  type PickState,
  type Target,
  adoptResult,
  buildSections,
  currentProfileText,
  discardIsActive,
  failedHeading,
  doneAction,
  emptyPick,
  focusAfterRun,
  headerVisible,
  labelGroupKeys,
  labelsByWorkspace,
  onHost,
  openClearConfirm,
  pickKeys,
  pressTarget,
  profileDisappeared,
  prunePick,
  retryKeysOf,
  profileDisplayNames,
  projectFullySelected,
  pruneSelection,
  runBulkAssign,
  summarizeBulk,
  toggleKey,
  toggleProject,
  undoPlan,
} from "./bulk-assign";
import {
  type ResultRecord,
  type UndoRecord,
  dismissedResults,
  getHostState,
  lock,
  isRemoving,
  profileEpoch,
  profileChangedSince,
  profileStatus,
  publishProfiles,
  setSession,
  subscribe,
  withdrawProfiles,
} from "./assign-lock";
import { type Profile, profileLabelsOf } from "../shared/profiles";

type Theme = PluginScreenProps["theme"];

const MIN_TARGET = 44;

const NO_PROFILES: readonly Profile[] = [];
const hostKey = (hostId: string, key: string) => `${hostId}\u0000${key}`;
type Focusable = { focus?: () => void };

/**
 * Select mode of the Assign workspaces card. It acts on the host this screen belongs to
 * (`host.id` of the screen props), because that is the host whose profile settings the screen
 * shows: profile ids and their environments are per host. State here is per device and in memory:
 * select mode and the selection belong to this screen visit; the run, the last result (with the
 * workspaces to retry) and the undo record are kept per host in assign-lock.ts for the app
 * session. Nothing is saved to settings. `profiles` is null while the settings are not readable.
 */
export function useBulkAssign(profiles: readonly Profile[] | null, hostId: string) {
  const paseo = usePaseo();
  const toast = useToast();
  const workspaceGroups = useWorkspaces({
    where: (workspace) => onHost(hostId)(workspace) && !workspace.background,
    groupBy: (workspace) => ({ key: workspace.ref.key, title: workspace.title ?? workspace.name }),
  });
  const projectGroups = useWorkspaces({
    where: (workspace) => onHost(hostId)(workspace) && !workspace.background,
    orderBy: (a, b) => a.projectDisplayName.localeCompare(b.projectDisplayName) || a.name.localeCompare(b.name),
    groupBy: (workspace) => ({ key: workspace.project.key, title: workspace.projectDisplayName }),
  });
  // One group per label and position, so each workspace's label order survives (the first known label is its profile).
  const labelGroups = useWorkspaces({
    where: onHost(hostId),
    groupBy: (workspace) => labelGroupKeys(workspace.ref.key, workspace.labels),
  });

  const [selectMode, setSelectMode] = useState(false);
  // The selection and the Clear confirmation opened for it; any change of the selection closes it.
  const [pick, setPick] = useState<PickState>(() => emptyPick(hostId));
  // The discard confirmation belongs to the undo record that was current when it opened.
  const [discardFor, setDiscardFor] = useState<UndoRecord | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mergedResult, setMergedResult] = useState<ResultRecord | null>(null);
  const summaryRef = useRef<Focusable | null>(null);
  const cancelRef = useRef<Focusable | null>(null);
  const clearChipRef = useRef<Focusable | null>(null);
  const firstChipRef = useRef<Focusable | null>(null);
  const keepRef = useRef<Focusable | null>(null);

  const list = profiles ?? NO_PROFILES;
  const profileIds = profiles ? profiles.map((profile) => profile.id) : null;
  const idsText = profileIds ? profileIds.join("\u0000") : null;
  // The registry is how a run keeps seeing profile deletions after this screen is gone.
  // Each screen publishes under its own token, so closing one cannot withdraw another's list.
  const owner = useRef<object>({}).current;
  useEffect(() => {
    if (idsText === null) withdrawProfiles(hostId, owner);
    else publishProfiles(hostId, idsText === "" ? [] : idsText.split("\u0000"), owner);
  }, [idsText, hostId, owner]);
  useEffect(() => () => withdrawProfiles(hostId, owner), [hostId, owner]);

  // Every index is by host and key: two hosts can list the same workspace key.
  const titles = new Map<string, string>();
  for (const group of workspaceGroups) {
    for (const reference of group.items) titles.set(hostKey(reference.hostId, reference.key), group.title ?? reference.id);
  }
  const labelsOf = labelsByWorkspace(labelGroups, hostId);
  const sections = buildSections(
    hostId,
    projectGroups,
    (reference) => titles.get(hostKey(reference.hostId, reference.key)) ?? reference.id,
  );
  const allItems = sections.flatMap((section) => section.items);
  const listedKeys = allItems.map((item) => item.key);
  const own = pick.hostId === hostId ? pick : emptyPick(hostId);
  // Shown pruned at once; the effect below prunes the stored selection for good.
  const selected = pruneSelection(own.keys, listedKeys);
  // Changing the selection ends the retry selection of the last result for good, also for a screen opened later.
  const select = (keys: ReadonlySet<string>) => {
    const last = getHostState(hostId).result;
    if (last) dismissedResults.add(last);
    setPick(pickKeys(hostId, keys));
  };
  const listedText = listedKeys.join("\u0000");
  // Until a list has arrived, an empty one is a list still loading; a retry selection must survive it.
  const listArrived = useRef(false);
  useEffect(() => {
    if (listedText !== "") listArrived.current = true;
    setPick((current) => prunePick(current, hostId, listedText === "" ? [] : listedText.split("\u0000"), !listArrived.current));
  }, [listedText, hostId]);

  const hostState = useSyncExternalStore(subscribe, () => getHostState(hostId));
  const running = hostState.run !== null;
  const confirmClear = own.confirmClear && selected.size === own.keys.size;
  const confirmDiscard = discardIsActive(discardFor, hostState.undo);
  // A new result (also one finished while this screen was closed) puts its failed workspaces back
  // in the selection, so the "still selected" text is true on any instance of the screen.
  if (hostState.result !== mergedResult) {
    setMergedResult(hostState.result);
    const adopted = adoptResult(hostId, hostState.result, listedKeys, !listArrived.current, dismissedResults);
    if (adopted) {
      setPick(adopted.pick);
      if (adopted.selectMode) setSelectMode(true);
    }
  }
  const names = profileDisplayNames(list);
  const known = new Map(list.map((profile) => [profile.id, names.get(profile.id) ?? profile.name]));

  // Focus: Cancel when the confirm row opens, the Clear chip when it closes; the summary when a
  // run starts (the pressed chip is about to be disabled), the first chip when it ends.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirmClear) cancelRef.current?.focus?.();
    else if (wasConfirming.current && !running) clearChipRef.current?.focus?.();
    wasConfirming.current = confirmClear;
  }, [confirmClear]);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (running) summaryRef.current?.focus?.();
    else if (wasRunning.current) {
      const cleared = hostState.result?.target.kind === "clear";
      const place = focusAfterRun({ selectedCount: selected.size, profileCount: list.length, cleared });
      (place === "summary" ? summaryRef : place === "first-profile" ? firstChipRef : clearChipRef).current?.focus?.();
    }
    wasRunning.current = running;
  }, [running]);
  useEffect(() => {
    if (confirmDiscard) keepRef.current?.focus?.();
  }, [confirmDiscard]);
  // The chip that had focus is gone when another device removes its profile; the summary is always there.
  const previousIds = useRef(profileIds);
  useEffect(() => {
    if (profileDisappeared(previousIds.current, profileIds) && selectMode && !running && !confirmClear) summaryRef.current?.focus?.();
    previousIds.current = profileIds;
  }, [idsText]);

  async function execute(target: Target, items: readonly Item[], profileName: string) {
    if (items.length === 0 || getHostState(hostId).run) return;
    // Move focus off the pressed chip before it is disabled by the run starting.
    summaryRef.current?.focus?.();
    setPick((current) => openClearConfirm(current, hostId, false));
    setExpanded(false);
    const epoch = profileEpoch();
    const total = items.length;
    // The run must not assign to a profile that was removed or created again after this press.
    const runTarget: Target = target.kind === "assign" ? { ...target, since: epoch } : target;
    let headline = "";
    toast.show(`Assigning ${total} workspaces…`);
    const outcomes = await runBulkAssign({
      hostId,
      items,
      target: runTarget,
      io: {
        readLabels: async (item) => {
          const fresh = await paseo.workspaces.ref(item.ref as WorkspaceRef).refresh();
          return fresh ? [...(fresh.labels ?? [])] : null;
        },
        write: async (item, label, assigned) => {
          await paseo.workspaces.ref(item.ref as WorkspaceRef).setLabel(label, { assigned });
        },
        profileStatus: (id) => profileStatus(hostId, id),
        profileChangedSince: (id, since) => profileChangedSince(hostId, id, since),
        profileRemoving: (id) => isRemoving(hostId, id),
        lock: (key, fn) => lock(hostId, key, fn),
      },
      nameOf: (id) => known.get(id) ?? id,
      // Published in the update that ends the run, so focus recovery sees the final selection.
      settle: (outcomes) => {
        headline = summarizeBulk(outcomes, runTarget, profileName, false).headline;
        return {
          result: { target: runTarget, profileName, outcomes, retryKeys: retryKeysOf(outcomes) },
          undo: undoPlan(outcomes).items.length > 0 ? { label: headline, outcomes, epoch } : null,
        };
      },
      onProgress: (done) => {
        if (total > 20 && done === Math.floor(total / 2)) toast.show(`Assigning ${done} of ${total}…`);
      },
    });
    if (!outcomes) return;
    toast.show(headline);
  }

  const selectedItems = allItems.filter((item) => selected.has(item.key));
  const hasUndo = hostState.undo !== null;

  function leave() {
    setSelectMode(false);
    select(new Set());
    setDiscardFor(null);
    setSession(hostId, { result: null, undo: null });
  }

  return {
    hostId,
    sections,
    allItems,
    selected,
    selectedItems,
    selectMode,
    running,
    hostState,
    confirmClear,
    confirmDiscard,
    expanded,
    known,
    labelsOf,
    summaryRef,
    cancelRef,
    clearChipRef,
    firstChipRef,
    keepRef,
    twoLabelCount: selectedItems.filter((item) => profileLabelsOf(labelsOf.get(item.key) ?? []).length > 1).length,
    setExpanded,
    setConfirmClear: (open: boolean) => setPick({ hostId, keys: selected, confirmClear: open }),
    enter: () => setSelectMode(true),
    done() {
      const action = doneAction({ running, hasUndo }, false);
      if (action === "confirm") setDiscardFor(hostState.undo);
      else if (action === "leave") leave();
    },
    discardAndLeave() {
      if (doneAction({ running, hasUndo }, confirmDiscard) === "leave") leave();
    },
    keepUndo: () => setDiscardFor(null),
    toggleItem(key: string) {
      if (!running) select(toggleKey(selected, key));
    },
    toggleProject(projectKey: string) {
      if (!running) select(toggleProject(selected, allItems, projectKey));
    },
    clearSelection: () => select(new Set()),
    assign(id: string) {
      const press = pressTarget({ kind: "assign", id }, names);
      return execute(press.target, selectedItems, press.profileName);
    },
    clear() {
      const press = pressTarget({ kind: "clear" }, names);
      return execute(press.target, selectedItems, press.profileName);
    },
    undo() {
      const record = getHostState(hostId).undo;
      if (!record) return;
      const plan = undoPlan(record.outcomes);
      void execute(
        plan.target.kind === "restore" ? { ...plan.target, since: record.epoch } : plan.target,
        plan.items,
        "",
      );
    },
  };
}

export type BulkController = ReturnType<typeof useBulkAssign>;

function Chip({
  theme,
  label,
  text,
  disabled,
  danger,
  onPress,
  focusRef,
}: {
  theme: Theme;
  label: string;
  text: string;
  disabled?: boolean;
  danger?: boolean;
  onPress(): void;
  focusRef?: { current: Focusable | null };
}) {
  return (
    <Pressable
      ref={focusRef as never}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: MIN_TARGET,
        justifyContent: "center",
        minWidth: MIN_TARGET,
        alignItems: "center",
        paddingHorizontal: 14,
        borderRadius: 14,
        maxWidth: 160,
        opacity: disabled ? 0.4 : 1,
        backgroundColor: danger ? theme.colors.statusDanger : theme.colors.surface2,
      }}
    >
      <Text numberOfLines={1} style={{ color: danger ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 13 }}>
        {text}
      </Text>
    </Pressable>
  );
}

function TextButton({ theme, label, text, disabled, onPress }: { theme: Theme; label?: string; text: string; disabled?: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? text}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{ minHeight: MIN_TARGET, minWidth: MIN_TARGET, justifyContent: "center", paddingHorizontal: 6, opacity: disabled ? 0.4 : 1 }}
    >
      <Text style={{ color: theme.colors.accent, fontSize: 13 }}>{text}</Text>
    </Pressable>
  );
}

/** The heading row: Select, or Done (which asks before discarding an Undo record). */
export function SelectHeader({ c, theme }: { c: BulkController; theme: Theme }) {
  // Select mode must stay leavable even when the last listed workspace disappears.
  if (!headerVisible(c.allItems.length, c.selectMode)) return null;
  return (
    <View style={{ gap: 4 }}>
      {c.confirmDiscard ? (
        <View style={{ gap: 4 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>Discard undo for the last change?</Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Chip theme={theme} text="Keep undo" label="Keep undo" focusRef={c.keepRef} onPress={c.keepUndo} />
            <Chip theme={theme} text="Discard" label="Discard undo and leave select mode" danger onPress={c.discardAndLeave} />
          </View>
        </View>
      ) : (
        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <TextButton
            theme={theme}
            text={c.selectMode ? "Done" : "Select"}
            label={c.selectMode && c.running ? "Done, unavailable while an assignment is running" : undefined}
            disabled={c.selectMode && c.running}
            onPress={() => (c.selectMode ? c.done() : c.enter())}
          />
        </View>
      )}
    </View>
  );
}

export function SelectRows({ c, theme }: { c: BulkController; theme: Theme }) {
  return (
    <>
      {c.sections.map((section) => {
        const all = projectFullySelected(c.selected, section.items, section.key);
        return (
          <View key={section.key}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text accessibilityRole="header" style={{ flex: 1, color: theme.colors.foreground, fontWeight: "600" }}>
                {section.title}
              </Text>
              <TextButton
                theme={theme}
                text={all ? "Clear" : "Select all"}
                label={all ? `Clear selection in ${section.title}` : `Select all workspaces in ${section.title}`}
                disabled={c.running}
                onPress={() => c.toggleProject(section.key)}
              />
            </View>
            {section.items.map((item) => {
              const checked = c.selected.has(item.key);
              const current = currentProfileText(c.labelsOf.get(item.key) ?? [], c.known);
              return (
                <Pressable
                  key={item.key}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked, disabled: c.running }}
                  accessibilityLabel={`${item.title}, ${current}`}
                  accessibilityHint={c.running ? "Unavailable while an assignment is running" : undefined}
                  onPress={() => c.toggleItem(item.key)}
                  style={{
                    minHeight: MIN_TARGET,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 10,
                    paddingHorizontal: 6,
                    borderRadius: 8,
                    backgroundColor: checked ? theme.colors.surface2 : "transparent",
                  }}
                >
                  <Text style={{ color: theme.colors.accent, fontSize: 18 }}>{checked ? "☑" : "☐"}</Text>
                  <Text numberOfLines={1} style={{ flex: 1, flexShrink: 1, minWidth: 96, color: theme.colors.foreground, fontSize: 14 }}>
                    {item.title}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={{ flexShrink: 1, maxWidth: "40%", textAlign: "right", color: theme.colors.foregroundMuted, fontSize: 12 }}
                  >
                    {current}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        );
      })}
    </>
  );
}

function OutcomeList({ lines, theme, danger }: { lines: string[]; theme: Theme; danger?: boolean }) {
  return (
    <ScrollView style={{ maxHeight: 240 }} nestedScrollEnabled>
      {lines.map((line, index) => (
        <Text
          key={`${index}:${line}`}
          style={{ fontSize: 12, color: danger && line.startsWith("! ") ? theme.colors.statusDanger : theme.colors.foregroundMuted }}
        >
          {line}
        </Text>
      ))}
    </ScrollView>
  );
}

/** Progress, the last result with its lists, and Undo. Lives in the main scroll content. */
export function ResultCard({ c, theme, cardStyle }: { c: BulkController; theme: Theme; cardStyle: object }) {
  const run = c.hostState.run;
  const record = c.hostState.result;
  if (!run && !record) return null;
  if (run) {
    return (
      <View style={cardStyle}>
        <Text style={{ color: theme.colors.foreground }}>
          {`An assignment is still running (${run.done} of ${run.total}).`}
        </Text>
      </View>
    );
  }
  if (!record) return null;
  const retrySelected = record.retryKeys.some((key) => c.selected.has(key));
  const summary = summarizeBulk(record.outcomes as readonly BulkOutcome[], record.target, record.profileName, c.expanded, retrySelected);
  return (
    <View style={cardStyle}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: theme.colors.foreground }}>
        {summary.headline}
      </Text>
      {summary.already ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{summary.already}</Text> : null}
      {summary.succeeded.length > 0 ? (
        <>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Succeeded</Text>
          <OutcomeList lines={summary.succeeded} theme={theme} />
        </>
      ) : null}
      {summary.failedTotal > 0 ? (
        <>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{failedHeading(retrySelected)}</Text>
          <OutcomeList lines={summary.failed} theme={theme} danger />
          {summary.failedTotal > summary.failed.length || c.expanded ? (
            <TextButton
              theme={theme}
              text={c.expanded ? "Show fewer" : `Show all ${summary.failedTotal}`}
              onPress={() => c.setExpanded(!c.expanded)}
            />
          ) : null}
        </>
      ) : null}
      {summary.footer ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{summary.footer}</Text> : null}
      {c.hostState.undo ? (
        <>
          <TextButton theme={theme} text="Undo" label="Undo the last change" onPress={c.undo} />
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Undo is available until you leave this session.</Text>
        </>
      ) : null}
    </View>
  );
}

/** The bounded bar pinned below the scroll area: summary row, then one line of chips or the confirm row. */
export function SelectBar({
  c,
  profiles,
  theme,
  onLayoutHeight,
}: {
  c: BulkController;
  profiles: readonly Profile[];
  theme: Theme;
  onLayoutHeight(height: number): void;
}) {
  const n = c.selected.size;
  const disabled = n === 0 || c.running;
  const run = c.hostState.run;
  const summary = run ? `Assigning ${run.done} of ${run.total}…` : `${n} selected`;
  // The spoken label does not change with every finished workspace; completion is announced once.
  const spoken = run ? `Assigning ${run.total} workspaces` : summary;
  return (
    <View
      onLayout={(event) => onLayoutHeight(event.nativeEvent.layout.height)}
      style={{
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        paddingHorizontal: 12,
        paddingTop: 4,
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexShrink: 1 }} ref={c.summaryRef as never} accessible focusable accessibilityLabel={spoken} accessibilityLiveRegion="polite">
          <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{summary}</Text>
        </View>
        {n > 0 && !run ? <TextButton theme={theme} text="Clear selection" onPress={c.clearSelection} /> : null}
      </View>
      {c.confirmClear ? (
        <View style={{ gap: 4, paddingBottom: 8 }}>
          <ScrollView style={{ maxHeight: 60 }}>
            <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
              {`Clear the profile of ${n} workspaces?${
                c.twoLabelCount > 0 ? ` This also removes ${c.twoLabelCount} of them from a second profile if they have one.` : ""
              }`}
            </Text>
          </ScrollView>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Chip theme={theme} text="Cancel" label="Cancel" focusRef={c.cancelRef} onPress={() => c.setConfirmClear(false)} />
            <Chip theme={theme} text="Clear" label={`Clear the profile of ${n} workspaces`} danger disabled={disabled} onPress={() => void c.clear()} />
          </View>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 8 }}>
          {profiles.map((profile, index) => {
            const name = c.known.get(profile.id) ?? profile.name;
            return (
              <Chip
                key={profile.id}
                focusRef={index === 0 ? c.firstChipRef : undefined}
                theme={theme}
                text={name}
                label={`Assign ${n} workspaces to ${name}`}
                disabled={disabled}
                onPress={() => void c.assign(profile.id)}
              />
            );
          })}
          <Chip
            theme={theme}
            focusRef={c.clearChipRef}
            text="Clear profile"
            label={`Clear the profile of ${n} workspaces`}
            disabled={disabled}
            onPress={() => c.setConfirmClear(true)}
          />
        </ScrollView>
      )}
    </View>
  );
}
