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
  importText: string;
  mode: ImportMode;
  /** The validated profiles for the text as it was checked. Null until a Check succeeds. */
  checked: ImportedProfile[] | null;
  errors: string[];
  confirming: boolean;
  applying: boolean;
  resultMessage: string | null;
  applyError: string | null;
}

export const initialProfileIoState: ProfileIoState = {
  includeEnv: false,
  exportText: null,
  exportSummary: null,
  exportError: null,
  copyFailed: false,
  importText: "",
  mode: "merge",
  checked: null,
  errors: [],
  confirming: false,
  applying: false,
  resultMessage: null,
  applyError: null,
};

export type ProfileIoAction =
  | { type: "toggleEnv" }
  | { type: "exported"; text: string; summary: string }
  | { type: "exportFailed"; message: string }
  | { type: "exportDone" }
  | { type: "copyFailed" }
  | { type: "setText"; text: string }
  | { type: "setMode"; mode: ImportMode }
  | { type: "checkOk"; profiles: ImportedProfile[] }
  | { type: "checkFailed"; errors: string[] }
  | { type: "requestConfirm" }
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

export function profileIoReducer(state: ProfileIoState, action: ProfileIoAction): ProfileIoState {
  switch (action.type) {
    case "toggleEnv":
      return { ...state, ...clearedExport, includeEnv: !state.includeEnv };
    case "exported":
      return { ...state, ...clearedExport, exportText: action.text, exportSummary: action.summary };
    case "exportFailed":
      return { ...state, ...clearedExport, exportError: action.message };
    case "exportDone":
      return { ...state, ...clearedExport };
    case "copyFailed":
      return { ...state, copyFailed: true };
    case "setText":
      if (state.applying) return state;
      return {
        ...state,
        importText: action.text,
        checked: null,
        errors: [],
        confirming: false,
        resultMessage: null,
        applyError: null,
      };
    case "setMode":
      if (state.applying || state.mode === action.mode) return state;
      // Validation does not depend on the mode, so a Check result stays valid.
      return { ...state, mode: action.mode, confirming: false, applyError: null };
    case "checkOk":
      return { ...state, checked: action.profiles, errors: [], confirming: false, resultMessage: null, applyError: null };
    case "checkFailed":
      return { ...state, checked: null, errors: action.errors, confirming: false, resultMessage: null, applyError: null };
    case "requestConfirm":
      return state.applying || !state.checked ? state : { ...state, confirming: true };
    case "cancelConfirm":
      return state.confirming ? { ...state, confirming: false } : state;
    case "applyStarted":
      return { ...state, applying: true, confirming: false, applyError: null, resultMessage: null };
    case "applySucceeded":
      return {
        ...state,
        applying: false,
        confirming: false,
        checked: null,
        errors: [],
        // Only if nothing newer was pasted meanwhile; the text can hold environment values.
        importText: state.importText === action.submitted ? "" : state.importText,
        resultMessage: action.message,
        applyError: null,
      };
    case "applyRefused":
      return { ...state, applying: false, confirming: false, checked: null, errors: [], applyError: action.message };
    case "applyFailed":
      return { ...state, applying: false, confirming: false, applyError: `Not imported. ${action.message}` };
    case "listChanged":
    case "editorOpened": {
      const clearsExport = action.type === "listChanged" && state.exportText !== null;
      if (!state.confirming && !clearsExport) return state;
      return { ...state, ...(clearsExport ? clearedExport : null), confirming: false };
    }
  }
}

/** Why Apply cannot be pressed now, or null. */
export function applyBlockReason(
  state: ProfileIoState,
  context: { editing: boolean; nothingToChange: boolean },
): string | null {
  if (context.editing) return "Finish or cancel editing a profile first.";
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

/** The one message a screen reader should hear for the card now, or null. */
export function announcementFor(state: ProfileIoState, plan: PlanResult | null): string | null {
  const first = state.resultMessage ?? state.applyError ?? state.errors[0];
  if (first) return first;
  if (!plan) return null;
  if (!plan.ok) return plan.message;
  return `Checked. ${describePlan(plan, state.mode).join(" ")}`;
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
        "Not imported. Profiles changed on another device or could not be saved. Your text is kept; press Check and try again.";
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
