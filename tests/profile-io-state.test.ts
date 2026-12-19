import { describe, expect, it, vi } from "vitest";
import {
  ApplyController,
  announcementFor,
  applyBlockReason,
  applyPress,
  initialProfileIoState,
  resolveEditing,
  profileIoReducer,
  type ProfileIoAction,
  type ProfileIoState,
} from "../client/profile-io-state";
import {
  PROFILE_IO_FORMAT,
  confirmationText,
  describePlan,
  parseProfileDocument,
  planImport,
  type ImportedProfile,
} from "../shared/profile-io";
import { ALL_PROFILES, resolveActive, type Profile } from "../shared/profiles";

const home: Profile = { id: "home", name: "Home", icon: "House", env: {}, envProviders: [] };
const work: Profile = { id: "work", name: "Work", icon: "Briefcase", env: { KEY: "v" }, envProviders: [] };

function run(actions: ProfileIoAction[], from: ProfileIoState = initialProfileIoState): ProfileIoState {
  return actions.reduce(profileIoReducer, from);
}

function imported(profiles: unknown[], includesEnv = false): ImportedProfile[] {
  const result = parseProfileDocument(
    JSON.stringify({ format: PROFILE_IO_FORMAT, version: 1, includesEnv, profiles }),
  );
  if (!result.ok) throw new Error(result.errors.join());
  return result.profiles;
}

const checked = (text: string, profiles = imported([{ id: "home", name: "H" }])) =>
  run([
    { type: "setText", text },
    { type: "checkOk", profiles },
  ]);

describe("profileIoReducer", () => {
  it("starts with the environment switch off and nothing shown", () => {
    expect(initialProfileIoState).toMatchObject({
      includeEnv: false,
      exportText: null,
      importText: "",
      mode: "merge",
      checked: null,
      confirming: false,
      applying: false,
    });
  });

  it("toggling the switch clears a shown export and the warning follows the switch", () => {
    const shown = run([{ type: "exported", text: "{}", summary: "s" }]);
    expect(shown.exportText).toBe("{}");
    const toggled = profileIoReducer(shown, { type: "toggleEnv" });
    expect(toggled).toMatchObject({ includeEnv: true, exportText: null, exportSummary: null });
    expect(profileIoReducer(toggled, { type: "toggleEnv" }).includeEnv).toBe(false);
  });

  it("done clears the export; a copy failure is remembered until then", () => {
    const state = run([{ type: "exported", text: "{}", summary: "s" }, { type: "copyFailed" }]);
    expect(state.copyFailed).toBe(true);
    expect(run([{ type: "exportDone" }], state)).toMatchObject({ exportText: null, copyFailed: false });
  });

  it("editing the text clears the check; changing the mode keeps it", () => {
    const state = checked("abc");
    expect(state.checked).not.toBeNull();
    expect(profileIoReducer(state, { type: "setMode", mode: "replace" }).checked).not.toBeNull();
    expect(profileIoReducer(state, { type: "setText", text: "abcd" }).checked).toBeNull();
  });

  it("a state kept across loading or error transitions keeps its text, mode and check", () => {
    // The owner lives above the status early returns, so these transitions only send listChanged.
    let state = run([{ type: "setMode", mode: "replace" }], checked("keep me"));
    state = run([{ type: "requestConfirm" }], state);
    expect(state.confirming).toBe(true);
    for (const _ of ["loading", "ready", "error", "ready"]) state = profileIoReducer(state, { type: "listChanged" });
    expect(state).toMatchObject({ importText: "keep me", mode: "replace", confirming: false });
    expect(state.checked).not.toBeNull();
  });

  it("opening an editor cancels a pending confirmation and a list change cancels it too", () => {
    const pending = run([{ type: "requestConfirm" }], checked("x"));
    expect(profileIoReducer(pending, { type: "editorOpened" }).confirming).toBe(false);
    expect(profileIoReducer(pending, { type: "listChanged" }).confirming).toBe(false);
    expect(profileIoReducer(pending, { type: "listChanged" }).checked).not.toBeNull();
  });

  it("a list change clears a stale export", () => {
    const state = run([{ type: "exported", text: "{}", summary: "s" }, { type: "listChanged" }]);
    expect(state.exportText).toBeNull();
  });

  it("returns the same state object when nothing changes", () => {
    expect(profileIoReducer(initialProfileIoState, { type: "listChanged" })).toBe(initialProfileIoState);
    expect(profileIoReducer(initialProfileIoState, { type: "editorOpened" })).toBe(initialProfileIoState);
  });

  it("ignores text and mode changes while applying", () => {
    const state = run([{ type: "applyStarted" }], checked("same"));
    expect(state.applying).toBe(true);
    expect(profileIoReducer(state, { type: "setText", text: "other" })).toBe(state);
    expect(profileIoReducer(state, { type: "setMode", mode: "replace" })).toBe(state);
    expect(profileIoReducer(state, { type: "requestConfirm" })).toBe(state);
  });

  it("clears the field after success only when it still holds the submitted text", () => {
    const started = run([{ type: "applyStarted" }], checked("submitted"));
    const done = profileIoReducer(started, { type: "applySucceeded", submitted: "submitted", message: "Imported." });
    expect(done).toMatchObject({ importText: "", checked: null, applying: false, resultMessage: "Imported." });
    const differing = profileIoReducer(started, { type: "applySucceeded", submitted: "older", message: "Imported." });
    expect(differing.importText).toBe("submitted");
    expect(differing.checked).toBeNull();
  });

  it("a refused apply keeps the text and clears the check, a thrown one keeps both", () => {
    const started = run([{ type: "applyStarted" }], checked("t"));
    const refused = profileIoReducer(started, { type: "applyRefused", message: "no" });
    expect(refused).toMatchObject({ importText: "t", checked: null, applying: false, applyError: "no", resultMessage: null });
    const failed = profileIoReducer(started, { type: "applyFailed", message: "boom" });
    expect(failed).toMatchObject({ importText: "t", applying: false, applyError: "Not imported. boom" });
    expect(failed.resultMessage).toBeNull();
  });
});

describe("applyBlockReason", () => {
  const ready = checked("t");
  const planned = { nothingToChange: false };
  it("blocks while an editor is open with the hint", () => {
    expect(applyBlockReason(ready, { editing: true, ...planned })).toBe("Finish or cancel editing a profile first.");
  });
  it("blocks without a check, while applying, and when nothing would change", () => {
    expect(applyBlockReason(initialProfileIoState, { editing: false, ...planned })).not.toBeNull();
    expect(applyBlockReason(run([{ type: "applyStarted" }], ready), { editing: false, ...planned })).not.toBeNull();
    expect(applyBlockReason(ready, { editing: false, nothingToChange: true })).not.toBeNull();
    expect(applyBlockReason(ready, { editing: false, ...planned })).toBeNull();
  });
});

describe("ApplyController", () => {
  const next = [home];
  it("a refused save reloads, and says so", async () => {
    const reload = vi.fn(async () => {});
    const controller = new ApplyController({ save: async () => false, reload });
    const outcome = await controller.apply(next, "r1");
    expect(reload).toHaveBeenCalledOnce();
    expect(outcome).toEqual({
      status: "refused",
      message:
        "Not imported. Profiles changed on another device or could not be saved. Your text is kept; press Check and try again.",
    });
  });

  it("a rejecting reload is caught and named", async () => {
    const controller = new ApplyController({
      save: async () => false,
      reload: async () => {
        throw new Error("offline");
      },
    });
    const outcome = await controller.apply(next, "r1");
    expect(outcome.status).toBe("refused");
    expect(outcome.status === "refused" && outcome.message).toContain("Could not reload the profiles either.");
  });

  it("a thrown save is a failure with the message, and never a success", async () => {
    const controller = new ApplyController({
      save: async () => {
        throw new Error("exploded");
      },
      reload: async () => {},
    });
    expect(await controller.apply(next, "r1")).toEqual({ status: "failed", message: "exploded" });
  });

  it("a second apply while one is pending does not save twice", async () => {
    let release: (ok: boolean) => void = () => {};
    const save = vi.fn(() => new Promise<boolean>((resolve) => (release = resolve)));
    const controller = new ApplyController({ save, reload: async () => {} });
    const first = controller.apply(next, "r1");
    expect(controller.busy).toBe(true);
    expect(await controller.apply(next, "r1")).toEqual({ status: "busy" });
    release(true);
    expect(await first).toEqual({ status: "saved" });
    expect(save).toHaveBeenCalledOnce();
    expect(controller.busy).toBe(false);
  });

  it("writes only the profiles list through the one save call", async () => {
    const save = vi.fn(async (_next: Profile[]) => true);
    await new ApplyController({ save, reload: async () => {} }).apply(next, "r1");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0]).toBe(next);
  });
});

describe("confirmation and preview text", () => {
  const cur = [home, work];
  const plan = (doc: ImportedProfile[], mode: "merge" | "replace", inUse: string[] = []) => {
    const result = planImport(cur, doc, mode, new Set(inUse));
    if (!result.ok) throw new Error(result.message);
    return result;
  };

  it("plain merge needs no confirmation; replace, env changes and label revivals do", () => {
    const addOne = imported([{ id: "play", name: "Play" }]);
    expect(confirmationText(plan(addOne, "merge"), "merge")).toBeNull();
    expect(confirmationText(plan(addOne, "replace"), "replace")).not.toBeNull();
    const clears = imported([{ id: "work", name: "Work", env: {}, envProviders: [] }], true);
    expect(confirmationText(plan(clears, "merge"), "merge")).toContain("Work");
    expect(confirmationText(plan(addOne, "merge", ["play"]), "merge")).toContain("Workspaces still carry the label of Play");
  });

  it("the replace wording is exact and does not promise Unassigned", () => {
    const text = confirmationText(plan(imported([{ id: "home", name: "Home", icon: "House" }]), "replace"), "replace");
    expect(text).toContain(
      "Replace 2 profile(s) with 1 from the text? Workspaces keep their labels. A workspace in a removed profile appears under another profile it also carries, or under Unassigned, and returns to the profile if you add it back. Devices that were viewing a removed profile show All until then and go back to that view when it is added again.",
    );
    expect(text).not.toContain("go to Unassigned");
  });

  it("previews counts, removed names and env lines", () => {
    const doc = imported([{ id: "home", name: "Home", icon: "House" }]);
    expect(describePlan(plan(doc, "merge"), "merge").join("\n")).toContain(
      "Nothing to change. These profiles are already here.",
    );
    const replace = describePlan(plan(doc, "replace"), "replace").join("\n");
    expect(replace).toContain("Will add 0, update 0, leave 1 unchanged and remove 1 profile(s): Work.");
    expect(replace).toContain("This text does not include environment values. Profiles that stay keep their environment values.");
    expect(replace).toContain("Replace deletes the environment values of 1 removed profile(s): Work. They cannot be recovered from this app.");
  });

  it("lists at most five names", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...home, id: `p${i}`, name: `P${i}` }));
    const result = planImport(many, imported([{ id: "keep", name: "Keep" }]), "replace", new Set());
    if (!result.ok) throw new Error("plan");
    expect(describePlan(result, "replace").join("\n")).toContain("P0, P1, P2, P3, P4 and 3 more");
  });
});

describe("device settings", () => {
  it("removal falls back to All and restoration returns the stored selection", () => {
    expect(resolveActive("work", [home])).toBe(ALL_PROFILES);
    expect(resolveActive("work", [home, work])).toBe("work");
  });
});

describe("review fixes (state)", () => {
  it("binds the save to the revision the plan was computed against", async () => {
    const save = vi.fn(async (_next: Profile[], _revision: string) => true);
    await new ApplyController({ save, reload: async () => {} }).apply([home], "rev-7");
    expect(save.mock.calls[0][1]).toBe("rev-7");
  });

  it("leaves the editor when its profile is gone", () => {
    expect(resolveEditing("work", ["home"])).toBeNull();
    expect(resolveEditing("home", ["home"])).toBe("home");
    expect(resolveEditing(null, ["home"])).toBeNull();
  });

  it("Apply asks again whenever there is a confirmation text", () => {
    expect(applyPress("Replace?")).toBe("confirm");
    expect(applyPress(null)).toBe("apply");
  });

  it("announces a valid Check and a planning failure", () => {
    const profiles = imported([{ id: "home", name: "H" }]);
    const state = checked("x", profiles);
    const plan = planImport([], profiles, "merge", new Set());
    expect(announcementFor(state, plan)).toMatch(/^Checked\. Will add 1/);
    const failed = planImport([], imported(Array.from({ length: 150 }, (_, i) => ({ id: `p${i}`, name: "n" }))), "merge", new Set());
    const many = planImport(
      Array.from({ length: 150 }, (_, i) => ({ ...home, id: `q${i}` })),
      imported(Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, name: "n" }))),
      "merge",
      new Set(),
    );
    expect(failed.ok).toBe(true);
    expect(many.ok).toBe(false);
    expect(announcementFor(state, many)).toMatch(/limit is 200/);
    expect(announcementFor(initialProfileIoState, null)).toBeNull();
  });
});
