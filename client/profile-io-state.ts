import { type ImportMode, type ImportedProfile, type PlanResult, describePlan } from "../shared/profile-io";
import type { Profile } from "../shared/profiles";

/**
 * Draft state of the Back up and move profiles card. Screen state of this device and this visit:
 * nothing here is stored, and the environment switch always starts off. The owner lives above the
 * status early returns of the Profiles screen, so a reload does not lose a paste.
 */
export interface ProfileIoState {
  includeEnv: boolean;
  exportText: string | null;
  exportSummary: string | null;
  exportError: string | null;
  copyFailed: boolean;
  /** Counts the exports made, so a late copy result for an earlier export is ignored. */
  exportSeq: number;
  importText: string;
  mode: ImportMode;
  /** The validated profiles for the text as it was checked. Null until a Check succeeds. */
  checked: ImportedProfile[] | null;
  errors: string[];
  /** The confirmation key the user was asked to answer, or null. Valid only while it equals the plan's key. */
  confirming: string | null;
  applying: boolean;
  resultMessage: string | null;
  applyError: string | null;
  /** The last completed action's message for screen readers. A new seq makes the same text announce again. */
  announcement: { seq: number; text: string } | null;
}

export const initialProfileIoState: ProfileIoState = {
  includeEnv: false,
  exportText: null,
  exportSummary: null,
  exportError: null,
  copyFailed: false,
  exportSeq: 0,
  importText: "",
  mode: "merge",
  checked: null,
  errors: [],
  confirming: null,
  applying: false,
  resultMessage: null,
  applyError: null,
  announcement: null,
};

export type ProfileIoAction =
  | { type: "toggleEnv" }
  | { type: "exported"; text: string; summary: string }
  | { type: "exportFailed"; message: string }
  | { type: "exportDone" }
  | { type: "copyFailed"; seq: number }
  | { type: "copied"; seq: number }
  | { type: "setText"; text: string }
  | { type: "setMode"; mode: ImportMode; announce?: string }
  | { type: "checkOk"; profiles: ImportedProfile[]; announce: string }
  | { type: "checkFailed"; errors: string[] }
  | { type: "requestConfirm"; key: string; announce: string }
  | { type: "cancelConfirm" }
  | { type: "applyStarted" }
  | { type: "applySucceeded"; submitted: string; message: string }
  | { type: "applyRefused"; message: string }
  | { type: "applyFailed"; message: string }
  | { type: "listChanged" }
  | { type: "editorOpened" };

const clearedExport = {
  exportText: null,
  exportSummary: null,
  exportError: null,
  copyFailed: false,
} as const;

/** `state` with `text` queued for screen readers; the counter makes a repeat of the same text count. */
function say(state: ProfileIoState, text: string): ProfileIoState {
  return { ...state, announcement: { seq: (state.announcement?.seq ?? 0) + 1, text } };
}

export function profileIoReducer(state: ProfileIoState, action: ProfileIoAction): ProfileIoState {
  switch (action.type) {
    case "toggleEnv":
      return { ...state, ...clearedExport, includeEnv: !state.includeEnv };
    case "exported":
      return {
        ...state,
        ...clearedExport,
        exportText: action.text,
        exportSummary: action.summary,
        exportSeq: state.exportSeq + 1,
      };
    case "exportFailed":
      return { ...state, ...clearedExport, exportError: action.message };
    case "exportDone":
      return { ...state, ...clearedExport };
    case "copyFailed":
      // A result for an export that is gone or replaced says nothing about the one shown now.
      return state.exportText !== null && action.seq === state.exportSeq ? { ...state, copyFailed: true } : state;
    case "copied":
      return state.copyFailed && action.seq === state.exportSeq ? { ...state, copyFailed: false } : state;
    case "setText":
      if (state.applying) return state;
      return {
        ...state,
        importText: action.text,
        checked: null,
        errors: [],
        confirming: null,
        resultMessage: null,
        applyError: null,
      };
    case "setMode":
      if (state.applying || state.mode === action.mode) return state;
      // Validation does not depend on the mode, so a Check result stays valid.
      return action.announce
        ? say({ ...state, mode: action.mode, confirming: null, applyError: null }, action.announce)
        : { ...state, mode: action.mode, confirming: null, applyError: null };
    case "checkOk":
      return say(
        { ...state, checked: action.profiles, errors: [], confirming: null, resultMessage: null, applyError: null },
        action.announce,
      );
    case "checkFailed":
      return say(
        { ...state, checked: null, errors: action.errors, confirming: null, resultMessage: null, applyError: null },
        action.errors.join(" "),
      );
    case "requestConfirm":
      return state.applying || !state.checked ? state : say({ ...state, confirming: action.key }, action.announce);
    case "cancelConfirm":
      return state.confirming !== null ? { ...state, confirming: null } : state;
    case "applyStarted":
      return { ...state, applying: true, confirming: null, applyError: null, resultMessage: null };
    case "applySucceeded":
      return say(
        {
          ...state,
          applying: false,
          confirming: null,
          checked: null,
          errors: [],
          // Only if nothing newer was pasted meanwhile; the text can hold environment values.
          importText: state.importText === action.submitted ? "" : state.importText,
          resultMessage: action.message,
          applyError: null,
        },
        action.message,
      );
    case "applyRefused":
      return say(
        { ...state, applying: false, confirming: null, checked: null, errors: [], applyError: action.message },
        action.message,
      );
    case "applyFailed":
      return say(
        { ...state, applying: false, confirming: null, applyError: `Import not confirmed. ${action.message}` },
        `Import not confirmed. ${action.message}`,
      );
    case "listChanged":
    case "editorOpened": {
      const clearsExport = action.type === "listChanged" && (state.exportText !== null || state.exportError !== null);
      if (state.confirming === null && !clearsExport) return state;
      return { ...state, ...(clearsExport ? clearedExport : null), confirming: null };
    }
  }
}

/** Why Apply cannot be pressed now, or null. */
export function applyBlockReason(
  state: ProfileIoState,
  context: { editing: boolean; removing: boolean; nothingToChange: boolean },
): string | null {
  if (context.editing) return "Finish or cancel editing a profile first.";
  if (context.removing) return "Wait for the profile removal to finish.";
  if (state.applying) return "Applying.";
  if (!state.checked) return "Press Check first.";
  if (context.nothingToChange) return "Nothing to change.";
  return null;
}

/** What the Apply button does: ask again first when the plan has a confirmation text. */
export function applyPress(confirmation: string | null): "confirm" | "apply" {
  return confirmation ? "confirm" : "apply";
}

/** The editor id to keep: null when that profile no longer exists in the list. */
export function resolveEditing(editing: string | null, ids: readonly string[]): string | null {
  return editing !== null && ids.includes(editing) ? editing : null;
}

/** What a screen reader hears after a Check: the preview, or why there is none. */
export function checkAnnouncement(plan: PlanResult, mode: ImportMode): string {
  return plan.ok ? `Checked. ${describePlan(plan, mode).join(" ")}` : plan.message;
}

/**
 * What a confirmation is bound to: the plan's key and the settings revision it was computed
 * against. A new revision gives a new binding in the same render, so an answer given for older
 * credentials never authorizes the plan before any effect runs.
 */
export function boundConfirmationKey(key: string | null, revision: string): string | null {
  return key === null ? null : JSON.stringify([revision, key]);
}

/**
 * The confirmation is on screen only while the user's answer is bound to the plan's current key:
 * a plan that changed underneath (another device added a label) must be confirmed afresh.
 */
export function confirmationShown(state: ProfileIoState, key: string | null): boolean {
  return key !== null && state.confirming === key;
}

/** Apply may run when the plan needs no confirmation, or the user confirmed exactly this plan. */
export function confirmationSatisfied(state: ProfileIoState, key: string | null): boolean {
  return key === null || state.confirming === key;
}

/** The editor and an import must not overlap: no new editor while an import is saving. */
export function editBlocked(state: ProfileIoState): boolean {
  return state.applying;
}

export const EDITOR_REMOVED_MESSAGE = "This profile was removed on another device.";

/**
 * The action for a change of the stored list's identity (its revision while ready, null while
 * loading or unreadable), or null when it is the same. Passing through loading counts as a change.
 */
/** Keeps only workspaces on the given host. */
export function onHost(hostId: string): (workspace: { readonly hostId: string }) => boolean {
  return (workspace) => workspace.hostId === hostId;
}

export function listChangeAction(previous: string | null, next: string | null): ProfileIoAction | null {
  return previous !== next ? { type: "listChanged" } : null;
}

/** What the unreadable-settings screen should say about a kept import, or null. */
export function unavailableNotes(state: ProfileIoState, settingsStatus: string): string[] {
  const notes: string[] = [];
  // reload() can resolve normally while the settings land in the error state, so the state decides.
  if (settingsStatus === "error") {
    notes.push("Could not reload the profile settings. Check the connection and try again.");
  }
  if (state.applyError) notes.push(state.applyError);
  if (state.importText.trim() !== "") {
    notes.push("Your pasted import text is kept and comes back when the profiles can be read again.");
  }
  return notes;
}

/**
 * Clipboard writes one after another, so the last one asked for is the last one written. A write
 * that is no longer the latest reports "superseded" and shows no notice.
 */
export class CopyQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private latest = 0;

  constructor(private readonly write: (text: string) => Promise<unknown>) {}

  copy(text: string): Promise<"copied" | "failed" | "superseded"> {
    const mine = ++this.latest;
    const run = this.tail.then(
      () => this.write(text),
    );
    this.tail = run.catch(() => undefined);
    return run.then(
      () => (mine === this.latest ? "copied" : "superseded"),
      () => (mine === this.latest ? "failed" : "superseded"),
    );
  }
}

export type ApplyOutcome =
  | { status: "busy" }
  | { status: "saved" }
  | { status: "refused"; message: string }
  | { status: "failed"; message: string };

/**
 * The one write: a single revision-guarded save of the whole list, so nothing partial can be
 * stored. A second call while one is pending is refused without saving.
 */
export class ApplyController {
  private pending = false;

  constructor(
    private readonly deps: {
      save(next: Profile[], revision: string): Promise<boolean>;
      reload(): Promise<void>;
    },
  ) {}

  get busy(): boolean {
    return this.pending;
  }

  /** `revision` is the one the plan was computed against; the host refuses it if newer. */
  async apply(next: Profile[], revision: string): Promise<ApplyOutcome> {
    if (this.pending) return { status: "busy" };
    this.pending = true;
    try {
      const saved = await this.deps.save(next, revision);
      if (saved) return { status: "saved" };
      let message =
        "Import not confirmed. Profiles changed on another device or could not be saved, or the answer was lost. Your text is kept. Check the profile list, then press Check and try again if it is unchanged.";
      try {
        await this.deps.reload();
      } catch {
        message += " Could not reload the profiles either.";
      }
      return { status: "refused", message };
    } catch (cause) {
      return { status: "failed", message: cause instanceof Error ? cause.message : String(cause) };
    } finally {
      this.pending = false;
    }
  }
}
