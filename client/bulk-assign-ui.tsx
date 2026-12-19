import {
  type PluginScreenProps,
  type WorkspaceRef,
  usePaseo,
  useHosts,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  type BulkOutcome,
  type Item,
  type Target,
  currentProfileText,
  profileDisplayNames,
  projectFullySelected,
  pruneSelection,
  runBulkAssign,
  summarizeBulk,
  toggleKey,
  toggleProject,
  undoPlan,
} from "./bulk-assign";
import { getHostState, lock, setSession, subscribe } from "./assign-lock";
import { type Profile, profileLabelsOf } from "../shared/profiles";

type Theme = PluginScreenProps["theme"];

const MIN_TARGET = 44;

/**
 * Select mode of the Assign workspaces card. State here is per device and in memory: select mode,
 * the chosen host and the selection belong to this screen visit; the run, the last result and the
 * undo record are kept per host in assign-lock.ts for the app session. Nothing is saved to settings.
 */
export function useBulkAssign(profiles: readonly Profile[]) {
  const paseo = usePaseo();
  const toast = useToast();
  const hosts = useHosts();
  const workspaceGroups = useWorkspaces({
    where: (workspace) => !workspace.background,
    groupBy: (workspace) => ({ key: workspace.ref.key, title: workspace.title ?? workspace.name }),
  });
  const projectGroups = useWorkspaces({
    where: (workspace) => !workspace.background,
    orderBy: (a, b) => a.projectDisplayName.localeCompare(b.projectDisplayName) || a.name.localeCompare(b.name),
    groupBy: (workspace) => ({ key: workspace.project.key, title: workspace.projectDisplayName }),
  });
  const labelGroups = useWorkspaces({ groupBy: (workspace) => workspace.labels });

  const [selectMode, setSelectMode] = useState(false);
  const [hostChoice, setHostChoice] = useState<string | null>(null);
  const [selectedRaw, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirmClear, setConfirmClear] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const latestProfiles = useRef(profiles);
  latestProfiles.current = profiles;

  const titles = new Map<string, string>();
  for (const group of workspaceGroups) {
    for (const reference of group.items) titles.set(reference.key, group.title ?? reference.id);
  }
  const labelsOf = new Map<string, string[]>();
  for (const group of labelGroups) {
    for (const reference of group.items) {
      labelsOf.set(reference.key, [...(labelsOf.get(reference.key) ?? []), String(group.key)]);
    }
  }
  const hostIds = [...new Set(projectGroups.flatMap((group) => group.items.map((reference) => reference.hostId)))];
  const hostId = hostChoice && hostIds.includes(hostChoice) ? hostChoice : (hostIds[0] ?? "");
  const sections = projectGroups
    .map((group) => ({
      key: group.key,
      title: group.title ?? group.key,
      items: group.items
        .filter((reference) => reference.hostId === hostId)
        .map(
          (reference): Item => ({
            key: reference.key,
            ref: reference,
            title: titles.get(reference.key) ?? reference.id,
            projectKey: group.key,
            projectTitle: group.title ?? group.key,
          }),
        ),
    }))
    .filter((section) => section.items.length > 0);
  const allItems = sections.flatMap((section) => section.items);
  const selected = pruneSelection(selectedRaw, allItems.map((item) => item.key));

  const hostState = useSyncExternalStore(subscribe, () => getHostState(hostId));
  const running = hostState.run !== null;
  const names = profileDisplayNames(profiles);
  const known = new Map(profiles.map((profile) => [profile.id, names.get(profile.id) ?? profile.name]));

  async function execute(target: Target, items: readonly Item[], profileName: string) {
    if (items.length === 0 || getHostState(hostId).run) return;
    setConfirmClear(false);
    setExpanded(false);
    const total = items.length;
    toast.show(`Assigning ${total} workspaces…`);
    const outcomes = await runBulkAssign({
      hostId,
      items,
      target,
      io: {
        readLabels: async (item) => {
          const fresh = await paseo.workspaces.ref(item.ref as WorkspaceRef).refresh();
          return fresh ? [...(fresh.labels ?? [])] : null;
        },
        write: async (item, label, assigned) => {
          await paseo.workspaces.ref(item.ref as WorkspaceRef).setLabel(label, { assigned });
        },
        profileExists: (id) => latestProfiles.current.some((profile) => profile.id === id),
        lock: (key, fn) => lock(hostId, key, fn),
      },
      nameOf: (id) => known.get(id) ?? id,
      onProgress: (done) => {
        if (total > 20 && done === Math.floor(total / 2)) toast.show(`Assigning ${done} of ${total}…`);
      },
    });
    if (!outcomes) return;
    const summary = summarizeBulk(outcomes, target, profileName, false);
    const changed = outcomes.some((outcome) => outcome.status === "assigned");
    setSession(hostId, {
      result: { target, profileName, outcomes },
      undo: changed ? { label: summary.headline, outcomes } : null,
    });
    // Failed workspaces stay selected; the others leave the selection.
    setSelected(new Set(outcomes.filter((outcome) => outcome.status === "failed").map((outcome) => outcome.key)));
    toast.show(summary.headline);
  }

  const selectedItems = allItems.filter((item) => selected.has(item.key));
  const profileName = (id: string) => names.get(id) ?? id;

  return {
    hostId,
    hosts,
    hostIds,
    sections,
    allItems,
    selected,
    selectedItems,
    selectMode,
    running,
    hostState,
    confirmClear,
    expanded,
    known,
    labelsOf,
    twoLabelCount: selectedItems.filter((item) => profileLabelsOf(labelsOf.get(item.key) ?? []).length > 1).length,
    setExpanded,
    setConfirmClear,
    chooseHost(next: string) {
      if (running) return;
      setHostChoice(next);
      setSelected(new Set());
      setConfirmClear(false);
    },
    enter: () => setSelectMode(true),
    leave() {
      setSelectMode(false);
      setSelected(new Set());
      setConfirmClear(false);
      setSession(hostId, { result: null, undo: null });
    },
    toggleItem(key: string) {
      if (!running) setSelected(toggleKey(selected, key));
    },
    toggleProject(projectKey: string) {
      if (!running) setSelected(toggleProject(selected, allItems, projectKey));
    },
    clearSelection: () => setSelected(new Set()),
    assign: (id: string) => execute({ kind: "assign", id }, selectedItems, profileName(id)),
    clear: () => execute({ kind: "clear" }, selectedItems, ""),
    undo() {
      const record = getHostState(hostId).undo;
      if (!record) return;
      const plan = undoPlan(record.outcomes);
      void execute(plan.target, plan.items, "");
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
}: {
  theme: Theme;
  label: string;
  text: string;
  disabled?: boolean;
  danger?: boolean;
  onPress(): void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: MIN_TARGET,
        justifyContent: "center",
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

/** The heading row and, in select mode, the rows with checkboxes. Replaces the per-row chips while selecting. */
export function SelectHeader({ c, theme }: { c: BulkController; theme: Theme }) {
  if (c.allItems.length === 0) return null;
  return (
    <View style={{ gap: 4 }}>
      {c.hostIds.length > 1 ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {c.hostIds.map((id) => {
            const host = c.hosts.find((candidate) => candidate.serverId === id);
            const offline = host ? host.status !== "online" : false;
            const active = id === c.hostId;
            return (
              <Pressable
                key={id}
                accessibilityRole="button"
                accessibilityLabel={`Host ${host?.label ?? id}`}
                accessibilityState={{ selected: active, disabled: offline || c.running }}
                disabled={offline || c.running}
                onPress={() => c.chooseHost(id)}
                style={{
                  minHeight: MIN_TARGET,
                  justifyContent: "center",
                  paddingHorizontal: 12,
                  borderRadius: 12,
                  opacity: offline ? 0.4 : 1,
                  backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                }}
              >
                <Text style={{ color: active ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 12 }}>
                  {host?.label ?? id}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <TextButton
          theme={theme}
          text={c.selectMode ? "Done" : "Select"}
          onPress={() => (c.selectMode ? c.leave() : c.enter())}
        />
      </View>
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
                  <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.foreground, fontSize: 14 }}>
                    {item.title}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{current}</Text>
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
  const summary = summarizeBulk(record.outcomes as readonly BulkOutcome[], record.target, record.profileName, c.expanded);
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
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>Failed, still selected</Text>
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
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text accessibilityLiveRegion="polite" accessibilityLabel={summary} style={{ color: theme.colors.foreground, fontSize: 13 }}>
          {summary}
        </Text>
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
            <Chip theme={theme} text="Cancel" label="Cancel" onPress={() => c.setConfirmClear(false)} />
            <Chip theme={theme} text="Clear" label={`Clear the profile of ${n} workspaces`} danger disabled={disabled} onPress={() => void c.clear()} />
          </View>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 8 }}>
          {profiles.map((profile) => {
            const name = c.known.get(profile.id) ?? profile.name;
            return (
              <Chip
                key={profile.id}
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
