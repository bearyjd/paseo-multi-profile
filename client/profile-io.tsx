import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { type Dispatch, useEffect, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type ImportMode,
  PROFILE_IO_MAX_CHARS,
  buildExport,
  confirmationKey,
  confirmationText,
  describePlan,
  exportSummary,
  importedSummary,
  parseProfileDocument,
  planImport,
} from "../shared/profile-io";
import type { Profile } from "../shared/profiles";
import {
  type ApplyController,
  CopyQueue,
  type ProfileIoAction,
  type ProfileIoState,
  applyBlockReason,
  applyPress,
  boundConfirmationKey,
  checkAnnouncement,
  confirmationSatisfied,
  confirmationShown,
} from "./profile-io-state";

const MONO = { fontFamily: "monospace" } as const;

function Button({
  label,
  onPress,
  disabled,
  theme,
  tone = "primary",
  selected,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
  theme: PluginScreenProps["theme"];
  tone?: "primary" | "plain";
  selected?: boolean;
}) {
  const primary = tone === "primary" || selected === true;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected === undefined ? { disabled: !!disabled } : { selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 44,
        paddingHorizontal: 14,
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface2,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ color: primary ? theme.colors.accentForeground : theme.colors.foreground, textAlign: "center" }}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Back up and move profiles: export and import of the host's profile list. All draft state is in
 * `io` (owned by the Profiles screen, this device and this visit only; never stored). The only
 * write is one save of the profiles list through `controller`.
 */
export function ProfileIoCard({
  profiles,
  theme,
  layout,
  io,
  dispatch,
  controller,
  inUse,
  editing,
  removing,
  revision,
  copies,
}: {
  profiles: readonly Profile[];
  theme: PluginScreenProps["theme"];
  layout: PluginScreenProps["layout"];
  io: ProfileIoState;
  dispatch: Dispatch<ProfileIoAction>;
  controller: ApplyController;
  inUse: ReadonlySet<string>;
  editing: boolean;
  /** A profile removal is still clearing workspace labels. */
  removing: boolean;
  /** The settings revision `profiles` was read at; the save is bound to it. */
  revision: string;
  /** Owned by the screen, which outlives this card, so copies stay in order across a remount. */
  copies: CopyQueue;
}) {
  const toast = useToast();
  const colors = theme.colors;
  const muted = { color: colors.foregroundMuted, fontSize: 12 } as const;
  const danger = { color: colors.statusDanger, fontSize: 13 } as const;
  const input = {
    color: colors.foreground,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    padding: 8,
    ...MONO,
  } as const;

  const plan = useMemo(
    () => (io.checked ? planImport(profiles, io.checked, io.mode, inUse) : null),
    [io.checked, io.mode, profiles, inUse],
  );
  const okPlan = plan && plan.ok ? plan : null;
  const confirmation = okPlan ? confirmationText(okPlan, io.mode) : null;
  const key = okPlan ? boundConfirmationKey(confirmationKey(okPlan, io.mode), revision) : null;
  const blocked = applyBlockReason(io, { editing, removing, nothingToChange: !!okPlan && !okPlan.changed });
  const applyBlocked = blocked !== null || !okPlan;

  const asking = confirmationShown(io, key);
  useEffect(() => {
    // The confirmation changed underneath (another device added or removed a label): drop the
    // answer, so it cannot authorize the new plan. Screen-reader messages are sent by the screen.
    if (io.confirming !== null && io.confirming !== key) dispatch({ type: "cancelConfirm" });
  }, [io.confirming, key, dispatch]);

  function createExport() {
    const built = buildExport(profiles, io.includeEnv);
    if (!built.ok) {
      dispatch({ type: "exportFailed", message: built.message });
      return;
    }
    dispatch({
      type: "exported",
      text: built.text,
      summary: exportSummary(built.count, built.envCount, io.includeEnv),
    });
  }

  async function copy() {
    if (!io.exportText) return;
    const seq = io.exportSeq;
    const withEnv = io.includeEnv;
    const outcome = await copies.copy(io.exportText);
    if (outcome === "superseded") return;
    if (outcome === "copied") {
      dispatch({ type: "copied", seq });
      toast.show(withEnv ? "Copied, including environment values." : "Copied.");
    } else {
      dispatch({ type: "copyFailed", seq });
    }
  }

  function check() {
    const result = parseProfileDocument(io.importText);
    dispatch(
      result.ok
        ? {
            type: "checkOk",
            profiles: result.profiles,
            announce: checkAnnouncement(planImport(profiles, result.profiles, io.mode, inUse), io.mode),
          }
        : { type: "checkFailed", errors: result.errors },
    );
  }

  function chooseMode(mode: ImportMode) {
    const announce = io.checked
      ? checkAnnouncement(planImport(profiles, io.checked, mode, inUse), mode)
      : undefined;
    dispatch({ type: "setMode", mode, announce });
  }

  async function apply() {
    if (!okPlan || applyBlocked || controller.busy || !confirmationSatisfied(io, key)) return;
    const submitted = io.importText;
    const mode = io.mode;
    dispatch({ type: "applyStarted" });
    const outcome = await controller.apply(okPlan.result, revision);
    if (outcome.status === "saved") {
      dispatch({ type: "applySucceeded", submitted, message: importedSummary(okPlan, mode) });
      toast.show("Profiles imported.");
    } else if (outcome.status === "refused") {
      dispatch({ type: "applyRefused", message: outcome.message });
    } else if (outcome.status === "failed") {
      dispatch({ type: "applyFailed", message: outcome.message });
    }
  }

  const modeHelp =
    io.mode === "merge"
      ? "Merge: profiles with a matching id are updated, new ones are added at the end, and the rest are kept."
      : "Replace: your profiles become exactly the ones in the text. Profiles not in it are removed.";
  const applyLabel = io.mode === "merge" ? "Apply merge" : "Apply replace";
  const confirmLabel = io.mode === "merge" ? "Apply now" : "Replace now";

  return (
    <View
      style={{
        padding: layout.compact ? 12 : 16,
        borderRadius: 10,
        backgroundColor: colors.surface1,
        gap: 10,
      }}
    >
      <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 16 }}>
        Back up and move profiles
      </Text>
      <Text style={muted}>
        Copy your profiles as text, then paste it into Import on another host, or keep it as a backup.
      </Text>

      <Text accessibilityRole="header" style={{ color: colors.foreground }}>
        Export
      </Text>
      <Pressable
        accessibilityRole="switch"
        accessibilityLabel="Include environment values"
        accessibilityState={{ checked: io.includeEnv }}
        accessibilityHint={
          io.includeEnv
            ? "The text will contain every environment value in plain text, including API keys. A clipboard history can keep it. Paste it only somewhere you trust."
            : "Names, icons and order only."
        }
        onPress={() => dispatch({ type: "toggleEnv" })}
        style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10 }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: io.includeEnv ? colors.accent : "transparent",
          }}
        />
        <Text style={{ color: colors.foreground, flex: 1 }}>Include environment values</Text>
      </Pressable>
      {profiles.length === 0 ? (
        <Text style={muted}>There are no profiles to export.</Text>
      ) : io.includeEnv ? (
        <Text accessibilityRole="alert" style={danger}>
          On: the text will contain every environment value in plain text, including API keys. Anyone who sees it or
          finds it in a clipboard history can use them. Paste it only somewhere you trust.
        </Text>
      ) : (
        <Text style={muted}>
          Off: names, icons and order only. API keys and other variables are not included.
        </Text>
      )}
      <View style={{ flexDirection: "row" }}>
        <Button label="Create export" theme={theme} disabled={profiles.length === 0} onPress={createExport} />
      </View>
      {io.exportError ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={danger}>
          {io.exportError}
        </Text>
      ) : null}
      {io.exportText ? (
        <View style={{ gap: 8 }}>
          <Text accessibilityLiveRegion="polite" style={muted}>
            {io.exportSummary}
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button label="Copy" theme={theme} onPress={() => void copy()} />
            <Button label="Done" theme={theme} tone="plain" onPress={() => dispatch({ type: "exportDone" })} />
          </View>
          {io.copyFailed ? (
            <Text accessibilityRole="alert" style={danger}>
              Could not copy. Select the text below and copy it by hand.
            </Text>
          ) : null}
          <ScrollView
            nestedScrollEnabled
            accessibilityLabel="Exported profiles"
            style={{ maxHeight: 240, borderWidth: 1, borderColor: colors.border, borderRadius: 8 }}
            contentContainerStyle={{ padding: 8 }}
          >
            <Text selectable style={{ color: colors.foreground, fontSize: 12, ...MONO }}>
              {io.exportText}
            </Text>
          </ScrollView>
        </View>
      ) : null}

      <Text accessibilityRole="header" style={{ color: colors.foreground, marginTop: 6 }}>
        Import
      </Text>
      <Text style={muted}>Paste text exported from this plugin. Nothing is changed until you choose Apply.</Text>
      <TextInput
        multiline
        editable={!io.applying}
        value={io.importText}
        onChangeText={(text) => dispatch({ type: "setText", text })}
        accessibilityLabel="Profiles to import"
        placeholder="Paste exported profiles here"
        placeholderTextColor={colors.foregroundMuted}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        style={[input, { minHeight: 160, maxHeight: 240, fontSize: 12 }]}
      />
      {io.importText.length > PROFILE_IO_MAX_CHARS ? (
        <Text style={muted}>That text is over the size limit. Check will say so.</Text>
      ) : null}
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          label="Merge"
          theme={theme}
          tone="plain"
          selected={io.mode === "merge"}
          disabled={io.applying}
          onPress={() => chooseMode("merge")}
        />
        <Button
          label="Replace"
          theme={theme}
          tone="plain"
          selected={io.mode === "replace"}
          disabled={io.applying}
          onPress={() => chooseMode("replace")}
        />
      </View>
      <Text style={muted}>{modeHelp}</Text>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Button
          label="Check"
          theme={theme}
          disabled={io.applying || io.importText.trim() === ""}
          onPress={check}
        />
        {!asking ? (
          <Button
            label={applyLabel}
            theme={theme}
            disabled={applyBlocked}
            onPress={() => (applyPress(confirmation) === "confirm" && key !== null && confirmation !== null
                  ? dispatch({ type: "requestConfirm", key, announce: confirmation })
                  : void apply())}
          />
        ) : null}
      </View>
      {(editing || removing) && blocked ? <Text style={muted}>{blocked}</Text> : null}
      {io.errors.length > 0 ? (
        <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ gap: 4 }}>
          {io.errors.map((error, index) => (
            <Text key={`${io.announcement?.seq}:${index}`} style={danger}>
              {error}
            </Text>
          ))}
        </View>
      ) : null}
      {plan && !plan.ok ? (
        <Text key={io.announcement?.seq} accessibilityRole="alert" accessibilityLiveRegion="assertive" style={danger}>
          {plan.message}
        </Text>
      ) : null}
      {okPlan ? (
        <View accessibilityLiveRegion="polite" style={{ gap: 4 }}>
          {describePlan(okPlan, io.mode).map((line, index) => (
            <Text key={`${io.announcement?.seq}:${index}`} style={{ color: colors.foreground, fontSize: 13 }}>
              {line}
            </Text>
          ))}
        </View>
      ) : null}
      {asking ? (
        <View style={{ gap: 8 }}>
          <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={danger}>
            {confirmation}
          </Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button label={confirmLabel} theme={theme} disabled={applyBlocked} onPress={() => void apply()} />
            <Button label="Cancel" theme={theme} tone="plain" onPress={() => dispatch({ type: "cancelConfirm" })} />
          </View>
        </View>
      ) : null}
      {io.applyError ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={danger}>
          {io.applyError}
        </Text>
      ) : null}
      {io.resultMessage ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.foreground, fontSize: 13 }}>
          {io.resultMessage}
        </Text>
      ) : null}
    </View>
  );
}
