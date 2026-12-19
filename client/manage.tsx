import {
  type PluginScreenProps,
  type WorkspaceRef,
  usePaseo,
  useSettings,
  useWorkspace,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { assignWorkspace, removeLabelQueued, saveImportedProfiles } from "./assign";
import { beginRemoval, getHostState, isProfileBusy, subscribe } from "./assign-lock";
import { carriersOf, labelsOnHost, onHost } from "./bulk-assign";
import { ResultCard, SelectBar, SelectHeader, SelectRows, useBulkAssign } from "./bulk-assign-ui";
import { copyText } from "@getpaseo/plugin/client/ui";
import { ProfileIoCard } from "./profile-io";
import { editedProfile } from "./profile-edit";
import {
  ApplyController,
  CopyQueue,
  EDITOR_REMOVED_MESSAGE,
  editBlocked,
  initialProfileIoState,
  listChangeAction,
  profileIoReducer,
  resolveEditing,
  unavailableNotes,
} from "./profile-io-state";
import { removalMessage } from "./project-sections";
import { AccessibilityInfo, PanResponder, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import {
  type Profile,
  MAX_RECENT_WORKSPACES,
  recentSettings,
  formatEnv,
  profileIdsInUse,
  profileLabel,
  profileOfKnown,
  profilesEqual,
  profilesSettings,
  uniqueProfileId,
} from "../shared/profiles";

const NO_PROFILES: readonly Profile[] = [];

/** A grip that reports vertical drag distance. Plain PanResponder, so it works on web and native. */
function DragHandle({
  theme,
  onStart,
  onMove,
  onEnd,
}: {
  theme: PluginScreenProps["theme"];
  onStart(): void;
  onMove(dy: number): void;
  onEnd(dy: number): void;
}) {
  const latest = useRef({ onStart, onMove, onEnd });
  latest.current = { onStart, onMove, onEnd };
  const responder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => latest.current.onStart(),
      onPanResponderMove: (_event, gesture) => latest.current.onMove(gesture.dy),
      onPanResponderRelease: (_event, gesture) => latest.current.onEnd(gesture.dy),
      onPanResponderTerminate: () => latest.current.onEnd(0),
    }),
  ).current;
  return (
    <View
      {...responder.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Drag to reorder"
      style={{ paddingHorizontal: 10, paddingVertical: 6 }}
    >
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 18 }}>≡</Text>
    </View>
  );
}

function AssignRow({
  reference,
  profiles,
  theme,
}: {
  reference: WorkspaceRef;
  profiles: readonly Profile[];
  theme: PluginScreenProps["theme"];
}) {
  const workspace = useWorkspace(reference);
  const paseo = usePaseo();
  const [error, setError] = useState<string | null>(null);
  const busy = useSyncExternalStore(subscribe, () => getHostState(reference.hostId).run !== null);
  if (!workspace) return null;
  const current = profileOfKnown(workspace.labels, new Set(profiles.map((profile) => profile.id)));
  const labels = workspace.labels;

  async function assign(next: string | null) {
    setError(null);
    try {
      await assignWorkspace(reference, paseo.workspaces.ref(reference), labels, next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  const options: { id: string | null; name: string }[] = [
    ...profiles.map((profile) => ({ id: profile.id, name: profile.name })),
    { id: null, name: "None" },
  ];
  return (
    <View style={{ gap: 6, paddingVertical: 6 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: 14 }}>
        {workspace.title ?? workspace.name}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {options.map((option) => {
          const selected = option.id === current;
          return (
            <Pressable
              key={option.id ?? "none"}
              accessibilityRole="button"
              accessibilityState={{ selected, disabled: busy }}
              accessibilityLabel={`Set ${workspace.title ?? workspace.name} to ${option.name}`}
              disabled={busy}
              onPress={() => void assign(option.id)}
              style={{
                opacity: busy ? 0.5 : 1,
                paddingVertical: 5,
                paddingHorizontal: 12,
                borderRadius: 12,
                backgroundColor: selected ? theme.colors.accent : theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  fontSize: 12,
                  color: selected ? theme.colors.accentForeground : theme.colors.foreground,
                }}
              >
                {option.name}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error ? (
        <Text style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{error}</Text>
      ) : null}
    </View>
  );
}

export function ManageScreen({ theme, layout, host }: PluginScreenProps) {
  const state = useSettings(profilesSettings);
  const sidebarSettings = useSettings(recentSettings);
  const [recentLimit, setRecentLimit] = useState("");
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const paseo = usePaseo();
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [envText, setEnvText] = useState("");
  const [providers, setProviders] = useState("");
  const [addMessage, setAddMessage] = useState<string | null>(null);
  // Draft state of the Back up and move profiles card. It lives here, above the loading and error
  // returns below, because those returns unmount every child and would lose a pasted text.
  const [io, dispatchIo] = useReducer(profileIoReducer, initialProfileIoState);
  const ioWrites = useRef<{ save(next: Profile[], revision: string): Promise<boolean>; reload(): Promise<void> } | null>(null);
  // Counts removals still clearing labels; an import waits for all of them.
  const [removals, setRemovals] = useState(0);
  const removing = removals > 0;
  // The clipboard queue lives with the screen: the card unmounts on a settings error.
  const copies = useRef<CopyQueue | null>(null);
  copies.current ??= new CopyQueue(copyText);
  const ioController = useRef<ApplyController | null>(null);
  ioController.current ??= new ApplyController({
    save: (next, revision) => ioWrites.current!.save(next, revision),
    reload: () => ioWrites.current!.reload(),
  });
  /** The profile as it was when the editor opened, to notice another client changing it. */
  const editBase = useRef<Profile | null>(null);
  const [drag, setDrag] = useState<{ id: string; dy: number } | null>(null);
  // Per device, in memory: whether a text input has focus (the pinned bar steps aside) and the bar's measured height.
  const [typing, setTyping] = useState(false);
  const [barHeight, setBarHeight] = useState(0);
  // Per device, in memory: bumped after a profile is removed so focus moves to the message, since the focused Remove button is gone.
  const [removedTick, setRemovedTick] = useState(0);
  const messageRef = useRef<{ focus?: () => void } | null>(null);
  useEffect(() => {
    if (removedTick > 0) messageRef.current?.focus?.();
  }, [removedTick]);
  const focusProps = { onFocus: () => setTyping(true), onBlur: () => setTyping(false) };
  // The settings revision identifies the stored list, so no render has to serialize it.
  const profilesKey = state.status === "ready" ? state.revision : null;
  const previousKey = useRef(profilesKey);
  useEffect(() => {
    // Any change underneath, including a reload that passes through loading, cancels a confirmation.
    const change = listChangeAction(previousKey.current, profilesKey);
    if (change) dispatchIo(change);
    previousKey.current = profilesKey;
  }, [profilesKey]);
  useEffect(() => {
    // Sent from here, not from the card: the card unmounts when the settings become unreadable, and
    // a repeated Check must be heard again. Android already announces the card's live regions.
    if (io.announcement && Platform.OS !== "android") {
      void AccessibilityInfo.announceForAccessibility(io.announcement.text);
    }
  }, [io.announcement]);
  const profileIds = state.status === "ready" ? state.values.profiles.map((profile) => profile.id) : null;
  useEffect(() => {
    // The profile being edited was removed here or on another device: leave the editor.
    if (profileIds && resolveEditing(editing, profileIds) === null && editing !== null) {
      setEditing(null);
      setTyping(false);
      setAddMessage(EDITOR_REMOVED_MESSAGE);
    }
  }, [editing, profilesKey]);
  useEffect(() => {
    if (editing !== null) dispatchIo({ type: "editorOpened" });
  }, [editing]);
  // Label revival is a per-host matter: only workspaces on this host can carry a label back.
  const hostLabelGroups = useWorkspaces({ where: onHost(host.id), groupBy: (workspace) => workspace.labels });
  const inUse = useMemo(
    () => profileIdsInUse([hostLabelGroups.map((group) => String(group.key))]),
    [hostLabelGroups],
  );

  const bulk = useBulkAssign(state.status === "ready" ? state.values.profiles : null, host.id);
  const layouts = useRef<Record<string, { y: number; h: number }>>({});
  // One group per label in use; used to avoid reusing the id of a removed profile. Profile ids
  // are per host, so only this host's workspaces count (carriersOf, labelsOnHost).
  const labelGroups = useWorkspaces({ groupBy: (workspace) => workspace.labels });
  // Remove reads the groups again after its save, so it sees workspaces labelled meanwhile.
  const labelGroupsRef = useRef(labelGroups);
  labelGroupsRef.current = labelGroups;
  // Only this host's workspaces: profiles and their labels are per host.
  const projects = useWorkspaces({
    where: (workspace) => onHost(host.id)(workspace) && !workspace.background,
    orderBy: (a, b) => a.projectDisplayName.localeCompare(b.projectDisplayName) || a.name.localeCompare(b.name),
    groupBy: (workspace) => ({ key: workspace.project.key, title: workspace.projectDisplayName }),
  });

  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { padding: layout.compact ? 16 : 24, gap: 12 },
      h: { color: theme.colors.foreground, fontSize: layout.compact ? 18 : 20 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      card: { padding: 12, borderRadius: 10, backgroundColor: theme.colors.surface1, gap: 8 },
      input: {
        color: theme.colors.foreground,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        padding: 8,
      },
      button: { padding: 10, borderRadius: 8, backgroundColor: theme.colors.accent },
      buttonText: { color: theme.colors.accentForeground, textAlign: "center" as const },
      link: { color: theme.colors.accent, fontSize: 13 },
      danger: { color: theme.colors.statusDanger, fontSize: 13 },
    }),
    [theme, layout.compact],
  );

  if (state.status === "loading") return <Text style={styles.muted}>Loading…</Text>;
  if (state.status !== "ready") {
    return (
      <ScrollView contentContainerStyle={styles.body} style={styles.screen}>
        <Text style={styles.h}>Profile settings are unreadable</Text>
        {unavailableNotes(io, state.status).map((note) => (
          <Text key={note} accessibilityRole="alert" style={styles.danger}>
            {note}
          </Text>
        ))}
        {state.status === "error" ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => void state.reload().catch(() => undefined)}
            style={[styles.button, { minHeight: 44, justifyContent: "center" as const }]}
          >
            <Text style={styles.buttonText}>Try again</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={() => void state.reset()} style={styles.button}>
          <Text style={styles.buttonText}>Reset to defaults</Text>
        </Pressable>
      </ScrollView>
    );
  }

  const profiles = state.values.profiles;
  ioWrites.current = {
    save: (next, revision) => saveImportedProfiles(host.id, () => state.save({ profiles: next }, revision)),
    reload: () => state.reload(),
  };
  const recentLimitValue = Number(recentLimit);
  const validRecentLimit =
    /^\d+$/.test(recentLimit) &&
    recentLimitValue >= 1 &&
    recentLimitValue <= MAX_RECENT_WORKSPACES;

  async function saveRecentLimit() {
    if (sidebarSettings.status !== "ready" || !validRecentLimit) return;
    const submitted = recentLimit;
    const saved = await sidebarSettings.save(
      { limit: recentLimitValue },
      sidebarSettings.revision,
    );
    // A refused save means this screen's revision is old; read the new one so Save works again.
    if (!saved) await sidebarSettings.reload();
    // Keep anything typed while the save was pending.
    if (saved) setRecentLimit((typed) => (typed === submitted ? "" : typed));
  }

  /**
   * Saves against the revision this render saw. If another client saved first the host refuses
   * it; reload so the screen shows what they saved, and say so instead of failing silently.
   */
  const save = async (next: Profile[]): Promise<boolean> => {
    const ok = await state.save({ profiles: next }, state.revision);
    if (!ok) {
      await state.reload();
      setAddMessage("Profiles changed on another device. Reloaded; check and try again.");
    }
    return ok;
  };

  async function add() {
    const trimmed = name.trim();
    if (!trimmed) {
      setAddMessage("Type a profile name first.");
      return;
    }
    // Skip ids that workspaces still carry from a removed profile, so they are not re-adopted.
    const id = uniqueProfileId(trimmed, [
      ...profiles.map((profile) => profile.id),
      ...profileIdsInUse([labelsOnHost(labelGroups, host.id)]),
    ]);
    const ok = await save([
      ...profiles,
      { id, name: trimmed, icon: "User", env: {}, envProviders: [] },
    ]);
    if (ok) {
      setName("");
      setAddMessage(`Added ${trimmed}.`);
    }
  }

  function moveTo(id: string, index: number) {
    const from = profiles.findIndex((profile) => profile.id === id);
    if (from < 0 || index < 0 || index >= profiles.length || index === from) return;
    const next = [...profiles];
    const [moved] = next.splice(from, 1);
    next.splice(index, 0, moved);
    void save(next);
  }

  /** Where a card dragged by `dy` would land, from the other cards' midpoints. */
  function dropIndex(id: string, dy: number): number {
    const own = layouts.current[id];
    if (!own) return profiles.findIndex((profile) => profile.id === id);
    const center = own.y + own.h / 2 + dy;
    return profiles.filter((profile) => {
      const other = layouts.current[profile.id];
      return profile.id !== id && other && other.y + other.h / 2 < center;
    }).length;
  }

  async function resetRecent() {
    if (resetting) return;
    setResetting(true);
    setResetError(null);
    try {
      if (!(await sidebarSettings.reset())) setResetError("Could not reset the Recent limit. Try again.");
    } catch {
      setResetError("Could not reset the Recent limit. Try again.");
    } finally {
      setResetting(false);
    }
  }

  /**
   * Removes the profile, then clears its label from the workspaces that still carry it. From the
   * start, assignments to the profile are refused, so no new carrier appears while this runs; the
   * clearing waits for each workspace's turn in the assignment queue.
   */
  async function remove(id: string) {
    const endRemoval = beginRemoval(host.id, id);
    if (!endRemoval) return;
    setRemovals((count) => count + 1);
    try {
      await removeProfile(id);
    } finally {
      endRemoval();
      setRemovals((count) => count - 1);
    }
  }

  async function removeProfile(id: string) {
    if (!(await save(profiles.filter((profile) => profile.id !== id)))) return;
    const carriers = carriersOf(labelGroupsRef.current, host.id, profileLabel(id));
    const results = await Promise.allSettled(
      carriers.map((reference) =>
        removeLabelQueued(host.id, reference.key, paseo.workspaces.ref(reference), profileLabel(id)),
      ),
    );
    const failed = results.filter((result) => result.status === "rejected").length;
    setAddMessage(removalMessage(carriers.length, failed));
    setRemovedTick((tick) => tick + 1);
  }

  /** Closing the editor unmounts its inputs, which may not report a blur (a native button press keeps the keyboard up). */
  function stopEditing() {
    setEditing(null);
    setTyping(false);
  }

  function startEdit(profile: Profile) {
    if (editBlocked(io)) return;
    editBase.current = profile;
    setEditing(profile.id);
    setEditName(profile.name);
    setEnvText(formatEnv(profile.env));
    setProviders(profile.envProviders.join(", "));
  }

  async function commitEdit(id: string) {
    const live = profiles.find((profile) => profile.id === id);
    const edited = live ? editedProfile(live, { name: editName, envText, providers }) : null;
    if (live && !edited) {
      setAddMessage("A profile needs a name.");
      return;
    }
    if (!live || !edited) {
      setAddMessage(EDITOR_REMOVED_MESSAGE);
      setEditing(null);
      return;
    }
    // Keep the draft and refuse to overwrite an edit made elsewhere since it was opened.
    if (editBase.current && !profilesEqual(editBase.current, live)) {
      editBase.current = live;
      setAddMessage("This profile changed on another device. Review the draft and save again.");
      return;
    }
    const { name, env, envProviders } = edited;
    const ok = await save(profiles.map((profile) =>
      profile.id === id ? { ...profile, name, env, envProviders } : profile,
    ));
    if (ok) stopEditing();
  }

  const showBar = bulk.selectMode && !typing;
  return (
    <View style={styles.screen}>
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={[styles.body, showBar ? { paddingBottom: barHeight + 16 } : null]}
      keyboardShouldPersistTaps="handled"
      scrollEnabled={drag === null}
    >
      <Text style={styles.h}>Profiles</Text>
      <Text style={styles.muted}>
        Assign profiles to individual workspaces. The sidebar keeps workspaces from the same project
        together.
      </Text>
      {sidebarSettings.status !== "ready" && sidebarSettings.status !== "loading" ? (
        <View style={styles.card}>
          <Text style={{ color: theme.colors.foreground }}>Recent workspaces</Text>
          <Text style={styles.muted}>The Recent setting could not be read. Other settings are unaffected.</Text>
          <Pressable
            accessibilityRole="button"
            disabled={resetting}
            onPress={() => void resetRecent()}
            style={[styles.button, resetting ? { opacity: 0.5 } : null]}
          >
            <Text style={styles.buttonText}>Reset Recent limit</Text>
          </Pressable>
          {resetError || sidebarSettings.saveError ? (
            <Text style={styles.danger}>{resetError ?? String(sidebarSettings.saveError)}</Text>
          ) : null}
        </View>
      ) : null}
      {sidebarSettings.status === "ready" ? (
        <View style={styles.card}>
          <Text style={{ color: theme.colors.foreground }}>Recent workspaces</Text>
          <Text style={styles.muted}>
            Show 1 to {MAX_RECENT_WORKSPACES} workspaces in Recent.
          </Text>
          <TextInput
            accessibilityLabel="Recent workspace limit"
            inputMode="numeric"
            value={recentLimit}
            placeholder={String(sidebarSettings.values.limit)}
            placeholderTextColor={theme.colors.foregroundMuted}
            onChangeText={setRecentLimit}
            onSubmitEditing={() => void saveRecentLimit()}
            style={styles.input}
            {...focusProps}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!validRecentLimit || sidebarSettings.saving}
            onPress={() => void saveRecentLimit()}
            style={[styles.button, !validRecentLimit || sidebarSettings.saving ? { opacity: 0.5 } : null]}
          >
            <Text style={styles.buttonText}>Save recent limit</Text>
          </Pressable>
          {sidebarSettings.saveError ? (
            <Text style={styles.danger}>{String(sidebarSettings.saveError)}</Text>
          ) : null}
        </View>
      ) : null}
      {state.saveError ? <Text style={styles.danger}>{String(state.saveError)}</Text> : null}
      {profiles.map((profile, index) => (
        <View
          key={profile.id}
          onLayout={(event) => {
            const { y, height } = event.nativeEvent.layout;
            layouts.current[profile.id] = { y, h: height };
          }}
          style={[
            styles.card,
            drag?.id === profile.id
              ? {
                  transform: [{ translateY: drag.dy }],
                  zIndex: 10,
                  borderWidth: 1,
                  borderColor: theme.colors.accent,
                }
              : null,
            drag && drag.id !== profile.id && dropIndex(drag.id, drag.dy) === index
              ? { borderTopWidth: 2, borderTopColor: theme.colors.accent }
              : null,
          ]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <DragHandle
              theme={theme}
              onStart={() => setDrag({ id: profile.id, dy: 0 })}
              onMove={(dy) => setDrag({ id: profile.id, dy })}
              onEnd={(dy) => {
                const target = dropIndex(profile.id, dy);
                setDrag(null);
                moveTo(profile.id, target);
              }}
            />
            <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 15 }}>
              {profile.name} <Text style={styles.muted}>({profile.id})</Text>
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move ${profile.name} up`}
              disabled={index === 0}
              onPress={() => moveTo(profile.id, index - 1)}
              style={{ padding: 8, opacity: index === 0 ? 0.3 : 1 }}
            >
              <Text style={{ color: theme.colors.foreground }}>▲</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Move ${profile.name} down`}
              disabled={index === profiles.length - 1}
              onPress={() => moveTo(profile.id, index + 1)}
              style={{ padding: 8, opacity: index === profiles.length - 1 ? 0.3 : 1 }}
            >
              <Text style={{ color: theme.colors.foreground }}>▼</Text>
            </Pressable>
          </View>
          <Text style={styles.muted}>
            {Object.keys(profile.env).length} environment variable(s)
          </Text>
          {editing === profile.id ? (
            <View style={{ gap: 8 }}>
              <Text style={styles.muted}>Name</Text>
              <TextInput
                value={editName}
                onChangeText={setEditName}
                accessibilityLabel={`Name of ${profile.name}`}
                style={styles.input}
                {...focusProps}
                placeholderTextColor={theme.colors.foregroundMuted}
                placeholder="Profile name"
              />
              <Text style={styles.muted}>
                Environment for agents in this profile, one KEY=value per line. Stored unencrypted on
                the daemon host.
              </Text>
              <TextInput
                multiline
                value={envText}
                onChangeText={setEnvText}
                accessibilityLabel={`Environment for ${profile.name}`}
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.input, { minHeight: 90 }]}
                {...focusProps}
                placeholderTextColor={theme.colors.foregroundMuted}
                placeholder="ANTHROPIC_API_KEY=sk-..."
              />
              <TextInput
                value={providers}
                onChangeText={setProviders}
                accessibilityLabel="Limit to providers"
                autoCapitalize="none"
                style={styles.input}
                {...focusProps}
                placeholderTextColor={theme.colors.foregroundMuted}
                placeholder="Limit to providers, comma separated (blank = all)"
              />
              <View style={{ flexDirection: "row", gap: 16 }}>
                <Pressable accessibilityRole="button" onPress={() => void commitEdit(profile.id)}>
                  <Text style={styles.link}>Save</Text>
                </Pressable>
                <Pressable accessibilityRole="button" onPress={stopEditing}>
                  <Text style={styles.link}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: "row", gap: 16 }}>
              <Pressable accessibilityRole="button" disabled={editBlocked(io)} onPress={() => startEdit(profile)}>
                <Text style={styles.link}>Edit</Text>
              </Pressable>
              {isProfileBusy(bulk.hostId, profile.id) ? (
                <Text style={styles.muted}>{`Assignment to ${profile.name} in progress.`}</Text>
              ) : (
                <Pressable accessibilityRole="button" onPress={() => void remove(profile.id)}>
                  <Text style={styles.danger}>Remove</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      ))}
      <View style={styles.card}>
        <TextInput
          value={name}
          onChangeText={setName}
          accessibilityLabel="New profile name"
          placeholder="New profile name"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={styles.input}
          {...focusProps}
          onSubmitEditing={() => void add()}
        />
        <Pressable accessibilityRole="button" onPress={() => void add()} style={styles.button}>
          <Text style={styles.buttonText}>Add profile</Text>
        </Pressable>
        {addMessage ? (
          <View ref={messageRef as never} accessible focusable accessibilityLiveRegion="polite">
            <Text style={styles.muted}>{addMessage}</Text>
          </View>
        ) : null}
        {state.saveError ? <Text style={styles.danger}>{String(state.saveError)}</Text> : null}
      </View>
      <ProfileIoCard
        profiles={profiles}
        theme={theme}
        layout={layout}
        io={io}
        dispatch={dispatchIo}
        controller={ioController.current}
        inUse={inUse}
        copies={copies.current}
        removing={removing}
        editing={resolveEditing(editing, profiles.map((profile) => profile.id)) !== null}
        revision={state.revision}
      />
      <Text style={[styles.h, { marginTop: 8 }]}>Assign workspaces</Text>
      <Text style={styles.muted}>
        {bulk.selectMode
          ? "Select workspaces, then choose a profile for all of them. Clear profile removes their assignment."
          : "Pick a profile for each workspace. None clears its assignment."}
      </Text>
      <ResultCard c={bulk} theme={theme} cardStyle={styles.card} />
      <View style={styles.card}>
        {projects.length === 0 && !bulk.selectMode ? (
          <Text style={styles.muted}>No workspaces yet.</Text>
        ) : (
          <>
            <SelectHeader c={bulk} theme={theme} />
            {projects.length === 0 ? <Text style={styles.muted}>No workspaces yet.</Text> : null}
            {bulk.selectMode && profiles.length === 0 ? (
              <Text style={styles.muted}>Add a profile above to assign workspaces to it.</Text>
            ) : null}
            {bulk.selectMode ? (
              <SelectRows c={bulk} theme={theme} />
            ) : (
              projects.map((project) => (
                <View key={project.key}>
                  <Text accessibilityRole="header" style={{ color: theme.colors.foreground, fontWeight: "600" }}>
                    {project.title}
                  </Text>
                  {project.items.map((reference) => (
                    <AssignRow key={reference.key} reference={reference} profiles={profiles} theme={theme} />
                  ))}
                </View>
              ))
            )}
          </>
        )}
      </View>
    </ScrollView>
    {showBar ? <SelectBar c={bulk} profiles={profiles} theme={theme} onLayoutHeight={setBarHeight} /> : null}
    </View>
  );
}
