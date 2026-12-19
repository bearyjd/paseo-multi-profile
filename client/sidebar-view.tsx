import {
  type PluginSidebarViewProps,
  type WorkspaceRef,
  type ProjectRef,
  useAgents,
  useSettings,
  useWorkspace,
  useWorkspaces,
  usePaseo,
} from "@getpaseo/plugin/client";
import type { WorkspaceIndicator as Indicator } from "@getpaseo/plugin";
import * as pluginUi from "@getpaseo/plugin/client/ui";
import type { ComponentType } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { projectSections } from "./project-sections";
import { displayedHistory, mergeVisits, queueVisit, unsavedVisits } from "./visit-history";
import { assignProfile } from "./assign";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import {
  announcementSignature,
  composeList,
  displayText,
  emptyKind,
  emptyMessage,
  filterRefs,
  filterSections,
  NO_OPERATION_ERRORS,
  anyActive,
  filterSummary,
  headerAction,
  isSectionOpen,
  keysOf,
  limitFilterText,
  matchWhere,
  normalizeFilter,
  reconcileTemporary,
  recentLimit,
  recentLimitNote,
  runGuarded,
  shouldAnnounce,
  shouldResetRows,
  throwOnArchiveError,
  withOperationError,
  failureLabel,
  withoutOperationError,
  type OperationErrors,
  type TemporaryCollapse,
} from "./sidebar-filter";
import {
  ALL_PROFILES,
  PINNED_WORKSPACES,
  RECENT_WORKSPACES,
  UNASSIGNED,
  activeSettings,
  recentSettings,
  resolveActive,
  profileOfKnown,
  profilesSettings,
  workspaceHistorySettings,
  type Profile,
} from "../shared/profiles";

const { Icon } = pluginUi;

// SDK 0.17 exposes theme colors only. Match Paseo's base row and small metadata text.
const rowText = { fontSize: 14, lineHeight: 20 };
const detailText = { fontSize: 12, lineHeight: 16 };

type Props = Pick<PluginSidebarViewProps, "theme" | "layout" | "navigation" | "active">;

// The plugin also runs on app versions that predate the host-rendered ProjectIcon.
const HostProjectIcon = (pluginUi as typeof pluginUi & {
  ProjectIcon?: ComponentType<{ project: ProjectRef; size?: number }>;
}).ProjectIcon;

function ProjectArtwork({ project, name, theme }: { project: ProjectRef; name: string; theme: Props["theme"] }) {
  if (HostProjectIcon) return <HostProjectIcon project={project} size={20} />;
  const shortName = name.trim().split("/").filter(Boolean).pop() ?? "";
  return (
    <View style={{
      width: 20, height: 20, borderRadius: 4,
      alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.surface2,
    }}>
      <Text numberOfLines={1} style={{ ...detailText, color: theme.colors.foreground }}>
        {Array.from(shortName)[0]?.toUpperCase()}
      </Text>
    </View>
  );
}

function WorkspaceIndicator({ status, theme }: {
  status: Indicator;
  theme: Props["theme"];
}) {
  const colors = theme.colors;
  if (status === "running") return <ActivityIndicator size="small" color={colors.accent} />;
  if (status === "needs_input" || status === "failed") {
    return (
      <Icon
        name={status === "failed" ? "CircleX" : "CircleAlert"}
        size={14}
        color={status === "failed" ? colors.statusDanger : colors.statusWarning}
      />
    );
  }
  return (
    <View style={{
      width: 7, height: 7, borderRadius: 4,
      backgroundColor: status === "attention" ? colors.statusSuccess : colors.foregroundMuted,
      opacity: status === "done" ? 0.5 : 1,
    }} />
  );
}

function WorkspaceRow({
  reference,
  profiles,
  props,
  indent = 0,
  showProject = true,
  resetToken,
  busy,
  onRun,
}: {
  reference: WorkspaceRef;
  profiles: readonly Profile[];
  props: Props;
  indent?: number;
  showProject?: boolean;
  /** Changes whenever the filter text or the chip changes; clears the menu and a pending archive. */
  resetToken: number;
  /** True while this workspace has a move, pin or archive running; the view owns that state. */
  busy: boolean;
  /** Runs an operation through the view, so its progress and failure outlive this row. */
  onRun(action: string, label: string, run: () => Promise<unknown>): Promise<boolean>;
}) {
  const { theme, navigation, active } = props;
  const workspace = useWorkspace(reference);
  const paseo = usePaseo();
  const [open, setOpen] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  // Counts menu openings and resets, so a slow operation cannot close or disarm a menu opened later.
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
    setOpen(false);
    setConfirmArchive(false);
  }, [resetToken]);
  if (!workspace) return null;
  const current = profileOfKnown(workspace.labels, new Set(profiles.map((profile) => profile.id)));
  const labels = workspace.labels;
  const label = workspace.title ?? workspace.name;
  // Failures outlive the row, so they name the project as well: two projects can both have "main".
  const failureName = failureLabel(label, workspace.projectDisplayName);
  // react-native-web forwards onContextMenu (right click); touch uses long press.
  const openMenu = (event?: { preventDefault?: () => void }) => {
    event?.preventDefault?.();
    // A second right click closes the menu, and cancels a pending archive.
    epoch.current += 1;
    if (open) setConfirmArchive(false);
    setOpen(!open);
  };
  const contextMenu = { onContextMenu: openMenu } as object;
  const selected = active.workspace?.key === reference.key;

  async function assign(next: string | null) {
    const started = epoch.current;
    const ok = await onRun("move", failureName, () =>
      assignProfile(paseo.workspaces.ref(reference), labels, next),
    );
    if (ok && started === epoch.current) {
      setOpen(false);
      // A move can leave the row mounted (Pinned), so it must not keep an armed archive.
      setConfirmArchive(false);
    }
  }

  async function archive() {
    if (!confirmArchive) {
      setConfirmArchive(true);
      return;
    }
    const started = epoch.current;
    const ok = await onRun("archive", failureName, async () =>
      throwOnArchiveError(await paseo.workspaces.ref(reference).archive()),
    );
    if (!ok && started === epoch.current) setConfirmArchive(false);
  }

  async function togglePin() {
    if (!workspace) return;
    const pin = workspace.pinnedAt === null;
    await onRun(pin ? "pin" : "unpin", failureName, () => paseo.workspaces.ref(reference).setPinned(pin));
  }

  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 28,
          paddingLeft: 12 + indent,
          paddingRight: 12,
          backgroundColor: selected ? theme.colors.surface2 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open workspace ${label}${workspace.indicatorLabel ? `, ${workspace.indicatorLabel}` : ""}`}
          style={{ flex: 1, minWidth: 0, paddingVertical: 4, flexDirection: "row", alignItems: "center", gap: 6 }}
          onPress={() => navigation.openWorkspace(reference)}
          onLongPress={() => openMenu()}
          {...contextMenu}
        >
          {showProject ? <ProjectArtwork project={workspace.project} name={workspace.projectDisplayName} theme={theme} /> : null}
          <View style={{ width: 20, alignItems: "center" }}>
            <WorkspaceIndicator status={workspace.indicator} theme={theme} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ color: theme.colors.foreground, ...rowText }}>
              {workspace.title ?? workspace.name}
            </Text>
            {(showProject || workspace.branch) && (
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, ...detailText }}>
                {showProject ? [workspace.projectDisplayName, workspace.branch].filter(Boolean).join(" · ") : workspace.branch}
              </Text>
            )}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="togglebutton"
          accessibilityLabel={`${workspace.pinnedAt ? "Unpin" : "Pin"} workspace ${label}`}
          accessibilityState={{ checked: workspace.pinnedAt !== null, disabled: busy }}
          disabled={busy}
          onPress={() => void togglePin()}
          style={{ alignItems: "center", justifyContent: "center", minWidth: 32, minHeight: 32 }}
        >
          <Icon
            name="Pin"
            size={15}
            color={workspace.pinnedAt ? theme.colors.accent : theme.colors.foregroundMuted}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Change profile of ${workspace.title ?? workspace.name}`}
          onPress={() => openMenu()}
          style={{
            flexShrink: 0,
            marginLeft: 8,
            paddingVertical: 3,
            paddingHorizontal: 8,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: current ? theme.colors.border : theme.colors.accent,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              ...detailText,
              color: current ? theme.colors.foregroundMuted : theme.colors.accent,
            }}
          >
            {current ? `${current} ▾` : "Assign ▾"}
          </Text>
        </Pressable>
      </View>
      {open ? (
        <View style={{ paddingLeft: 24 + indent, paddingBottom: 4 }}>
          {profiles.map((profile) => (
            <Pressable
              key={profile.id}
              accessibilityRole="button"
              accessibilityLabel={`Move to ${profile.name}`}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => void assign(profile.id)}
              style={{ paddingVertical: 4, paddingHorizontal: 12 }}
            >
              <Text style={{ color: theme.colors.accent, ...detailText }}>
                Move to {profile.name}
                {profile.id === current ? " (current)" : ""}
              </Text>
            </Pressable>
          ))}
          {current ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Remove from profile"
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => void assign(null)}
              style={{ paddingVertical: 4, paddingHorizontal: 12 }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, ...detailText }}>
                Remove from profile
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${confirmArchive ? "Confirm archive of" : "Archive"} ${label}`}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={() => void archive()}
            style={{ paddingVertical: 4, paddingHorizontal: 12 }}
          >
            <Text style={{ color: theme.colors.statusDanger, ...detailText }}>
              {confirmArchive ? "Tap again to archive this workspace" : "Archive workspace"}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function ProjectHeader({
  first,
  label,
  count,
  hasActiveSubagents,
  open,
  onToggle,
  resetToken,
  props,
}: {
  first: WorkspaceRef;
  label: string;
  count: number;
  hasActiveSubagents: boolean;
  open: boolean;
  onToggle(): void;
  /** Changes whenever the filter text changes; closes the New workspace menu. */
  resetToken: number;
  props: Props;
}) {
  const { theme, navigation } = props;
  const project = useWorkspace(first, (workspace) => workspace.project);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    setMenu(false);
  }, [resetToken]);
  const show = (event?: { preventDefault?: () => void }) => {
    event?.preventDefault?.();
    setMenu((value) => !value);
  };
  return (
    <View>
      <TreeHeader
        label={label}
        count={count}
        depth={1}
        project={project ?? undefined}
        hasActiveSubagents={hasActiveSubagents}
        open={open}
        onToggle={onToggle}
        theme={theme}
        onMenu={show}
      />
      {menu && project ? (
        <View style={{ paddingLeft: 36, paddingBottom: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`New workspace in ${label}`}
            onPress={() => {
              setMenu(false);
              navigation.openProject(project);
            }}
            style={{ paddingVertical: 4, paddingHorizontal: 12 }}
          >
            <Text style={{ color: theme.colors.accent, ...detailText }}>
              New workspace in {label}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close menu"
            onPress={() => setMenu(false)}
            style={{ paddingVertical: 4, paddingHorizontal: 12 }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, ...detailText }}>Close</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function Chip({
  label,
  selected,
  onPress,
  theme,
}: {
  label: string;
  selected: boolean;
  onPress(): void;
  theme: Props["theme"];
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`Show ${label}`}
      onPress={onPress}
      style={{
        paddingVertical: 4,
        paddingHorizontal: 10,
        borderRadius: 12,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface2,
      }}
    >
      <Text
        style={{
          ...rowText,
          color: selected ? theme.colors.accentForeground : theme.colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function TreeHeader({
  label,
  count,
  depth,
  hasActiveSubagents = false,
  project,
  open,
  onToggle,
  onMenu,
  theme,
}: {
  label: string;
  count: number;
  depth: 0 | 1;
  hasActiveSubagents?: boolean;
  project?: ProjectRef;
  open: boolean;
  onToggle(): void;
  /** Right click or long press. */
  onMenu?: (event?: { preventDefault?: () => void }) => void;
  theme: Props["theme"];
}) {
  const contextMenu = onMenu ? ({ onContextMenu: onMenu } as object) : {};
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={`${open ? "Collapse" : "Expand"} ${label}`}
      accessibilityHint={hasActiveSubagents ? "Active subagents" : undefined}
      onPress={onToggle}
      onLongPress={onMenu ? () => onMenu() : undefined}
      {...contextMenu}
      style={{
        flexDirection: "row",
        alignItems: "center",
        minHeight: 28,
        paddingRight: 12,
        paddingLeft: 12 + depth * 12,
        gap: 6,
      }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, ...detailText, width: 12 }}>
        {open ? "▾" : "▸"}
      </Text>
      {project ? <ProjectArtwork project={project} name={label} theme={theme} /> : null}
      <Text
        numberOfLines={1}
        style={{
          flex: 1,
          color:
            depth === 0 || hasActiveSubagents ? theme.colors.foreground : theme.colors.foregroundMuted,
          ...rowText,
        }}
      >
        {label}
      </Text>
      {hasActiveSubagents ? (
        <Text style={{ color: theme.colors.statusSuccess, ...detailText }}>● Active</Text>
      ) : null}
      <Text style={{ color: theme.colors.foregroundMuted, ...detailText }}>{count}</Text>
    </Pressable>
  );
}

/**
 * VoiceOver has no live region, so the count is announced once typing pauses. It speaks only when
 * the signature (count and empty state) changes, not whenever the echoed text does.
 */
function FilterAnnouncer({
  signature,
  typed,
  message,
}: {
  signature: string | null;
  /** The filter text; every change restarts the pause, so announcements never cut into typing. */
  typed: string;
  message: string;
}) {
  const latest = useRef(message);
  latest.current = message;
  const spoken = useRef<string | null>(null);
  useEffect(() => {
    if (signature === null) spoken.current = null;
    if (!shouldAnnounce(spoken.current, signature) || Platform.OS !== "ios") return;
    const timer = setTimeout(() => {
      spoken.current = signature;
      AccessibilityInfo.announceForAccessibility(latest.current);
    }, 600);
    return () => clearTimeout(timer);
  }, [signature, typed]);
  return null;
}

export function ProfileSidebarView(props: PluginSidebarViewProps) {
  const { theme } = props;
  const profileState = useSettings(profilesSettings);
  const activeState = useSettings(activeSettings);
  const history = useSettings(workspaceHistorySettings);
  const recentState = useSettings(recentSettings);
  const [recentRetry, setRecentRetry] = useState(0);
  useEffect(() => {
    // A failed read is not retried by the host, so ask again until the saved limit is known.
    if (recentState.status !== "error") return;
    const timer = setTimeout(() => {
      // The next attempt is scheduled only once this reload has settled, so reloads never overlap.
      const again = () => setRecentRetry((count) => count + 1);
      recentState.reload().then(again, again);
    }, 5000);
    return () => clearTimeout(timer);
  }, [recentState.status, recentRetry]);
  // Per device and per session: the filter text is component state and is never saved.
  const [text, setText] = useState("");
  const [resetToken, setResetToken] = useState(0);
  const [temporary, setTemporary] = useState<TemporaryCollapse>({
    set: new Set(),
    context: { text: "", active: "" },
  });
  // Per host session, one failure per workspace key, so concurrent failures all stay visible.
  const [operationErrors, setOperationErrors] = useState<OperationErrors>(NO_OPERATION_ERRORS);
  // Per workspace key, owned here so a move, pin or archive stays guarded after its row unmounts.
  const inFlight = useRef(new Set<string>());
  const [busyKeys, setBusyKeys] = useState<ReadonlySet<string>>(new Set());
  const inputRef = useRef<TextInput>(null);
  const flushing = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flush, setFlush] = useState(0);
  const selectedKey = props.active.workspace?.key ?? null;
  useEffect(() => {
    if (!selectedKey) return;
    queueVisit(unsavedVisits, selectedKey, Date.now());
    setFlush((count) => count + 1);
  }, [selectedKey]);
  const resettingHistory = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    // The history only remembers when workspaces were opened, so an unreadable document is replaced
    // by an empty one; the visits waiting in memory are then saved into it.
    if (history.status === "invalid" && !resettingHistory.current) {
      resettingHistory.current = true;
      // A failed reset is tried again after a pause, not as soon as the host reports new settings.
      const done = (ok: boolean) => {
        if (ok) {
          resettingHistory.current = false;
          return;
        }
        resetTimer.current = setTimeout(() => {
          resetTimer.current = null;
          resettingHistory.current = false;
          setFlush((count) => count + 1);
        }, 5000);
      };
      void history.reset().then(done, () => done(false));
      return;
    }
    if (history.status === "error") {
      // A failed read is not retried by the host, so ask again later.
      retryTimer.current ??= setTimeout(() => {
        retryTimer.current = null;
        void history.reload();
        setFlush((count) => count + 1);
      }, 5000);
      return;
    }
    if (history.status !== "ready" || history.saving) return;
    if (flushing.current || retryTimer.current || unsavedVisits.size === 0) return;
    flushing.current = true;
    const batch = [...unsavedVisits];
    const retryLater = () => {
      flushing.current = false;
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        setFlush((count) => count + 1);
      }, 5000);
      // The save may have lost a race with another window, so read the newer revision.
      void history.reload();
    };
    void history
      .save({ openedAt: mergeVisits(history.values.openedAt, batch) }, history.revision)
      .then((saved) => {
        if (!saved) return retryLater();
        flushing.current = false;
        for (const [key, time] of batch) {
          if (unsavedVisits.get(key) === time) unsavedVisits.delete(key);
        }
        setFlush((count) => count + 1);
      }, retryLater);
  }, [history, flush]);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      if (resetTimer.current) clearTimeout(resetTimer.current);
      resetTimer.current = null;
    },
    [],
  );
  // Visits not saved yet count too, or a failing save would hide what was just opened.
  const openedAt = useMemo(
    () => displayedHistory(history, unsavedVisits),
    [history, flush],
  );
  const recent = useWorkspaces({
    where: (workspace) =>
      !workspace.background && (!!workspace.lastPromptAt || !!openedAt[workspace.ref.key]),
    orderBy: (a, b) => {
      const time = (workspace: typeof a) =>
        Math.max(openedAt[workspace.ref.key] ?? 0, Date.parse(workspace.lastPromptAt ?? "") || 0);
      return time(b) - time(a) || a.ref.key.localeCompare(b.ref.key);
    },
  });
  const pinned = useWorkspaces({
    where: (workspace) => !workspace.background && workspace.pinnedAt !== null,
    orderBy: ["pinnedAt", "desc"],
  });
  const profiles = useMemo(
    () => (profileState.status === "ready" ? profileState.values.profiles : []),
    [profileState],
  );
  const knownProfileIds = useMemo(() => new Set(profiles.map((profile) => profile.id)), [profiles]);
  // A device may still point at a profile another device has since removed.
  const active = resolveActive(
    activeState.status === "ready" ? activeState.values.active : ALL_PROFILES,
    profiles,
  );
  const showUnassigned = activeState.status === "ready" ? activeState.values.showUnassigned : true;
  const collapsed = useMemo(
    () => new Set(activeState.status === "ready" ? activeState.values.collapsed : []),
    [activeState],
  );

  const agentGroups = useAgents({
    where: (agent) => !agent.background,
    groupBy: (agent) => agent.workspace.key,
  });
  // Background children count too: they are grouped under their parent's visible workspace.
  const activeSubagents = useAgents({
    where: (agent) =>
      agent.parentAgent !== null &&
      (agent.status === "running" ||
        agent.status === "initializing" ||
        (agent.backgroundWork?.count ?? 0) > 0),
    groupBy: (agent) => [
      `workspace:${agent.workspace.key}`,
      ...(agent.parentAgent ? [`parent:${agent.parentAgent.key}`] : []),
    ],
  });
  const workspacesWithActiveSubagents = useMemo(() => {
    const activityKeys = new Set(activeSubagents.map((group) => group.key));
    return new Set(
      agentGroups
        .filter(
          (group) =>
            activityKeys.has(`workspace:${group.key}`) ||
            group.items.some((agent) => activityKeys.has(`parent:${agent.key}`)),
        )
        .map((group) => group.key),
    );
  }, [activeSubagents, agentGroups]);
  const workspacesWithReportedSubagents = useWorkspaces({
    where: (workspace) =>
      "activeProviderSubagentCount" in workspace &&
      typeof workspace.activeProviderSubagentCount === "number" &&
      workspace.activeProviderSubagentCount > 0,
  });
  const reportedSubagentWorkspaceKeys = useMemo(
    () => new Set(workspacesWithReportedSubagents.map((workspace) => workspace.key)),
    [workspacesWithReportedSubagents],
  );
  const groups = useWorkspaces({
    where: (workspace) => !workspace.background,
    orderBy: (a, b) =>
      a.projectDisplayName.localeCompare(b.projectDisplayName) || a.name.localeCompare(b.name),
    groupBy: (workspace) => ({ key: workspace.project.key, title: workspace.projectDisplayName }),
  });
  const assignments = useWorkspaces({
    where: (workspace) => !workspace.background,
    groupBy: (workspace) => profileOfKnown(workspace.labels, knownProfileIds) ?? UNASSIGNED,
  });
  const everything = useWorkspaces();
  const needle = normalizeFilter(text);
  const matched = useWorkspaces({ where: matchWhere(needle) });
  const keep = useMemo(() => (needle === null ? null : keysOf(matched)), [needle, matched]);
  const sections = useMemo(
    () => projectSections(groups, assignments, profiles, active, showUnassigned),
    [groups, assignments, profiles, active, showUnassigned],
  );

  const filteredSections = useMemo(
    () => (keep ? filterSections(sections, keep) : sections),
    [sections, keep],
  );
  // The Active badge is project-wide, so it reads the unfiltered workspaces of a project.
  const unfilteredItems = useMemo(
    () => new Map(groups.map((group) => [group.key, group.items])),
    [groups],
  );
  const filtering = needle !== null;
  const shownText = displayText(text);
  // Collapses made while filtering are discarded, not only hidden, once the text or chip changes.
  useEffect(() => {
    setTemporary((state) => reconcileTemporary(state, { text, active }));
  }, [text, active]);
  // The resolved chip can change without a tap (a profile deleted elsewhere), so disarm rows then too.
  useEffect(() => {
    setResetToken((count) => count + 1);
  }, [active]);

  if (profileState.status !== "ready" || activeState.status !== "ready") {
    return (
      <Text style={{ color: theme.colors.foregroundMuted, padding: 12, ...detailText }}>
        {profileState.status === "loading" || activeState.status === "loading"
          ? "Loading profiles…"
          : "Profile settings could not be read."}
      </Text>
    );
  }

  const choose = (next: string) => {
    // Rows can survive a chip switch (same workspace, same section), so disarm menus and archives.
    setResetToken((count) => count + 1);
    void activeState.save({ ...activeState.values, active: next }, activeState.revision);
  };
  const context = { text, active };
  // The effect above discards a stale set after the render; until then it reads as empty.
  const filterCollapsed = reconcileTemporary(temporary, context).set;
  const onHeader = (key: string) => {
    const action = headerAction(filtering, collapsed, filterCollapsed, key);
    if (action.kind === "temporary") {
      setTemporary({ set: action.set, context });
      return;
    }
    void activeState.save({ ...activeState.values, collapsed: action.collapsed }, activeState.revision);
  };
  const isOpen = (key: string) => isSectionOpen(filtering, collapsed, filterCollapsed, key);
  const changeText = (next: string) => {
    const limited = limitFilterText(next);
    if (shouldResetRows(text, limited)) setResetToken((count) => count + 1);
    setText(limited);
  };
  const clearFilter = () => {
    changeText("");
    inputRef.current?.focus();
  };
  const runOperation = (key: string, workspaceLabel: string, action: string, run: () => Promise<unknown>) =>
    runGuarded({
      inFlight: inFlight.current,
      key,
      workspaceLabel,
      action,
      run,
      onStart: () => setOperationErrors(NO_OPERATION_ERRORS),
      onError: (message) => setOperationErrors((errors) => withOperationError(errors, key, message)),
      onChange: () => setBusyKeys(new Set(inFlight.current)),
    });

  const unfilteredList =
    active === RECENT_WORKSPACES
      ? recent.slice(0, recentLimit(recentState))
      : active === PINNED_WORKSPACES
        ? pinned
        : null;
  const workspaceList =
    active === RECENT_WORKSPACES
      ? composeList(recent, recentLimit(recentState), keep)
      : active === PINNED_WORKSPACES
        ? keep
          ? filterRefs(pinned, keep)
          : pinned
        : null;
  const shown = workspaceList?.length ?? filteredSections.reduce((sum, section) => sum + section.count, 0);
  const unfilteredShown =
    unfilteredList?.length ?? sections.reduce((sum, section) => sum + section.count, 0);
  const empty = emptyKind(unfilteredShown, shown, needle);
  const hidden = Math.max(0, everything.length - groups.reduce((sum, group) => sum + group.items.length, 0));

  const footer = filterSummary(shown, filtering ? shownText : null, hidden);
  const muted = { color: theme.colors.foregroundMuted, ...detailText };
  return (
    <ScrollView keyboardShouldPersistTaps="handled" stickyHeaderIndices={[0]}>
      {/* Sticky and first, so a failure stays in view however far the list is scrolled. */}
      <View style={{ backgroundColor: theme.colors.surface0 }}>
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 160 }}>
          {[...operationErrors].map(([errorKey, message]) => (
            <View key={errorKey} style={{ flexDirection: "row", alignItems: "center", paddingLeft: 12 }}>
              <Text
                accessibilityLiveRegion="polite"
                role="alert"
                style={{ flex: 1, color: theme.colors.statusDanger, ...detailText, paddingVertical: 12 }}
              >
                {message}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Dismiss error: ${message}`}
                onPress={() => setOperationErrors((errors) => withoutOperationError(errors, errorKey))}
                style={{ alignItems: "center", justifyContent: "center", minWidth: 44, minHeight: 44 }}
              >
                <Icon name="X" size={16} color={theme.colors.statusDanger} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 12 }}>
        <Chip label="All" selected={active === ALL_PROFILES} onPress={() => choose(ALL_PROFILES)} theme={theme} />
        <Chip label="Recent" selected={active === RECENT_WORKSPACES} onPress={() => choose(RECENT_WORKSPACES)} theme={theme} />
        <Chip label="Pinned" selected={active === PINNED_WORKSPACES} onPress={() => choose(PINNED_WORKSPACES)} theme={theme} />
        {profiles.map((profile) => (
          <Chip
            key={profile.id}
            label={profile.name}
            selected={active === profile.id}
            onPress={() => choose(profile.id)}
            theme={theme}
          />
        ))}
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 44,
          marginHorizontal: 12,
          paddingLeft: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={changeText}
          placeholder="Filter workspaces"
          placeholderTextColor={theme.colors.foregroundMuted}
          accessibilityLabel="Filter workspaces"
          role="searchbox"
          returnKeyType="search"
          blurOnSubmit
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          onKeyPress={(event) => {
            if (event.nativeEvent.key === "Escape") clearFilter();
          }}
          style={{ flex: 1, minHeight: 44, fontSize: 16, color: theme.colors.foreground }}
        />
        {text !== "" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear filter"
            onPress={clearFilter}
            style={{ alignItems: "center", justifyContent: "center", minWidth: 32, minHeight: 32 }}
          >
            <Icon name="X" size={16} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
      {recentLimitNote(active, needle, recentState) ? (
        <Text style={{ ...muted, paddingHorizontal: 12, paddingTop: 4 }}>
          Recent limit unavailable, showing the default.
        </Text>
      ) : null}
      {workspaceList?.map((reference) => (
        <WorkspaceRow
          key={reference.key}
          reference={reference}
          profiles={profiles}
          props={props}
          resetToken={resetToken}
          busy={busyKeys.has(reference.key)}
          onRun={(action, label, run) => runOperation(reference.key, label, action, run)}
        />
      ))}
      {empty === "initial" && workspaceList ? (
        <Text style={{ ...muted, padding: 12 }}>
          {active === RECENT_WORKSPACES ? "No recent workspaces yet." : "No pinned workspaces yet."}
        </Text>
      ) : null}
      {empty === "filtered" ? (
        <View style={{ padding: 12, gap: 6 }}>
          <Text style={muted}>{emptyMessage(shownText)}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Clear filter"
            onPress={clearFilter}
            style={{ alignSelf: "flex-start", justifyContent: "center", minHeight: 32, paddingHorizontal: 4 }}
          >
            <Text style={{ color: theme.colors.accent, ...detailText }}>Clear filter</Text>
          </Pressable>
        </View>
      ) : null}
      {filteredSections.map((section) => {
        const sectionKey = `p:${section.id}`;
        const open = isOpen(sectionKey);
        return (
          <View key={section.id} style={{ paddingBottom: 6 }}>
            <TreeHeader
              label={section.name}
              count={section.count}
              depth={0}
              open={open}
              onToggle={() => onHeader(sectionKey)}
              theme={theme}
            />
            {open
              ? section.groups.map((group) => {
                  const bucket = group.key;
                  const groupKey = `g:${section.id}:${bucket}`;
                  const groupOpen = isOpen(groupKey);
                  const wholeProject = unfilteredItems.get(group.key) ?? group.items;
                  return (
                    <View key={group.key}>
                      <ProjectHeader
                        first={group.items[0]}
                        label={group.title ?? bucket}
                        count={group.items.length}
                        hasActiveSubagents={anyActive(
                          wholeProject,
                          workspacesWithActiveSubagents,
                          reportedSubagentWorkspaceKeys,
                        )}
                        open={groupOpen}
                        onToggle={() => onHeader(groupKey)}
                        resetToken={resetToken}
                        props={props}
                      />
                      {groupOpen
                        ? group.items.map((reference) => (
                            <WorkspaceRow
                              key={reference.key}
                              reference={reference}
                              profiles={profiles}
                              props={props}
                              indent={24}
                              showProject={false}
                              resetToken={resetToken}
                              busy={busyKeys.has(reference.key)}
                              onRun={(action, label, run) => runOperation(reference.key, label, action, run)}
                            />
                          ))
                        : null}
                    </View>
                  );
                })
              : null}
          </View>
        );
      })}
      <Text accessibilityLiveRegion="polite" role="status" style={{ ...muted, padding: 12 }}>
        {footer}
      </Text>
      <FilterAnnouncer signature={announcementSignature(filtering, shown, empty)} typed={text} message={footer} />
    </ScrollView>
  );
}
