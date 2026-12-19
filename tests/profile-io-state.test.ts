import { describe, expect, it, vi } from "vitest";
import {
  ApplyController,
  CopyQueue,
  EDITOR_REMOVED_MESSAGE,
  checkAnnouncement,
  confirmationSatisfied,
  confirmationShown,
  editBlocked,
  listChangeAction,
  onHost,
  unavailableNotes,
  applyBlockReason,
  applyPress,
  boundConfirmationKey,
  initialProfileIoState,
  resolveEditing,
  profileIoReducer,
  type ProfileIoAction,
  type ProfileIoState,
} from "../client/profile-io-state";
import {
  PROFILE_IO_FORMAT,
  confirmationKey,
  confirmationText,
  describePlan,
  parseProfileDocument,
  planImport,
  type ImportedProfile,
} from "../shared/profile-io";
import { ALL_PROFILES, profileIdsInUse, resolveActive, type Profile } from "../shared/profiles";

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

const ASK = { type: "requestConfirm", key: "k", announce: "Replace?" } as const;
const checked = (text: string, profiles = imported([{ id: "home", name: "H" }])) =>
  run([
    { type: "setText", text },
    { type: "checkOk", profiles, announce: "Checked." },
  ]);

describe("profileIoReducer", () => {
  it("starts with the environment switch off and nothing shown", () => {
    expect(initialProfileIoState).toMatchObject({
      includeEnv: false,
      exportText: null,
      importText: "",
      mode: "merge",
      checked: null,
      confirming: null,
      applying: false,
    });
  });

  it("pressing Check twice on the same invalid text gives two different announcements", () => {
    const fail: ProfileIoAction = { type: "checkFailed", errors: ["bad"] };
    const once = profileIoReducer(initialProfileIoState, fail);
    const twice = profileIoReducer(once, fail);
    expect(twice.announcement?.text).toBe(once.announcement?.text);
    expect(twice.announcement?.seq).not.toBe(once.announcement?.seq);
  });

  it("toggling the switch clears a shown export and the warning follows the switch", () => {
    const shown = run([{ type: "exported", text: "{}", summary: "s" }]);
    expect(shown.exportText).toBe("{}");
    const toggled = profileIoReducer(shown, { type: "toggleEnv" });
    expect(toggled).toMatchObject({ includeEnv: true, exportText: null, exportSummary: null });
    expect(profileIoReducer(toggled, { type: "toggleEnv" }).includeEnv).toBe(false);
  });

  it("done clears the export; a copy failure is remembered until then", () => {
    const state = run([{ type: "exported", text: "{}", summary: "s" }, { type: "copyFailed", seq: 1 }]);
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
    state = run([ASK], state);
    expect(state.confirming).toBe("k");
    for (const _ of ["loading", "ready", "error", "ready"]) state = profileIoReducer(state, { type: "listChanged" });
    expect(state).toMatchObject({ importText: "keep me", mode: "replace", confirming: null });
    expect(state.checked).not.toBeNull();
  });

  it("opening an editor cancels a pending confirmation and a list change cancels it too", () => {
    const pending = run([ASK], checked("x"));
    expect(profileIoReducer(pending, { type: "editorOpened" }).confirming).toBeNull();
    expect(profileIoReducer(pending, { type: "listChanged" }).confirming).toBeNull();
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
    expect(profileIoReducer(state, ASK)).toBe(state);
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
    expect(failed).toMatchObject({ importText: "t", applying: false, applyError: "Import not confirmed. boom" });
    expect(failed.resultMessage).toBeNull();
  });
});

describe("applyBlockReason", () => {
  const ready = checked("t");
  const planned = { nothingToChange: false };
  it("blocks while an editor is open with the hint", () => {
    expect(applyBlockReason(ready, { editing: true, removing: false, ...planned })).toBe("Finish or cancel editing a profile first.");
  });
  it("blocks while a removal is still clearing labels", () => {
    expect(applyBlockReason(ready, { editing: false, removing: true, ...planned })).toBe(
      "Wait for the profile removal to finish.",
    );
  });
  it("blocks without a check, while applying, and when nothing would change", () => {
    expect(applyBlockReason(initialProfileIoState, { editing: false, removing: false, ...planned })).not.toBeNull();
    expect(applyBlockReason(run([{ type: "applyStarted" }], ready), { editing: false, removing: false, ...planned })).not.toBeNull();
    expect(applyBlockReason(ready, { editing: false, removing: false, nothingToChange: true })).not.toBeNull();
    expect(applyBlockReason(ready, { editing: false, removing: false, ...planned })).toBeNull();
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
        "Import not confirmed. Profiles changed on another device or could not be saved, or the answer was lost. Your text is kept. Check the profile list, then press Check and try again if it is unchanged.",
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
    expect(confirmationText(plan(addOne, "merge", ["play"]), "merge")).not.toContain("will receive");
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

  it("describes a valid Check and a planning failure for screen readers", () => {
    const profiles = imported([{ id: "home", name: "H" }]);
    expect(checkAnnouncement(planImport([], profiles, "merge", new Set()), "merge")).toMatch(/^Checked\. Will add 1/);
    const many = planImport(
      Array.from({ length: 150 }, (_, i) => ({ ...home, id: `q${i}` })),
      imported(Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, name: "n" }))),
      "merge",
      new Set(),
    );
    expect(checkAnnouncement(many, "merge")).toMatch(/limit is 200/);
  });
});

describe("review fixes (round 2)", () => {
  const exportedState = () => run([{ type: "exported", text: "{}", summary: "s" }]);

  it("a successful retry clears an earlier copy failure", () => {
    const failed = profileIoReducer(exportedState(), { type: "copyFailed", seq: 1 });
    expect(failed.copyFailed).toBe(true);
    expect(profileIoReducer(failed, { type: "copied", seq: 1 }).copyFailed).toBe(false);
  });

  it("a late copy result for an earlier export is ignored", () => {
    const second = run([{ type: "exportDone" }, { type: "exported", text: "{}", summary: "s" }], exportedState());
    expect(second.exportSeq).toBe(2);
    expect(profileIoReducer(second, { type: "copyFailed", seq: 1 })).toBe(second);
    const gone = run([{ type: "exportDone" }], exportedState());
    expect(profileIoReducer(gone, { type: "copyFailed", seq: 1 })).toBe(gone);
  });

  it("every completed action announces, and a repeat of the same text announces again", () => {
    const failed = run([{ type: "checkFailed", errors: ["Profile 1: a", "Profile 2: b"] }]);
    expect(failed.announcement).toEqual({ seq: 1, text: "Profile 1: a Profile 2: b" });
    const again = profileIoReducer(failed, { type: "checkFailed", errors: ["Profile 1: a", "Profile 2: b"] });
    expect(again.announcement).toEqual({ seq: 2, text: "Profile 1: a Profile 2: b" });
    const asked = run([ASK], checked("t"));
    expect(asked.announcement?.text).toBe("Replace?");
    const refused = run([{ type: "applyRefused", message: "Not imported. Changed." }], asked);
    expect(refused.announcement?.text).toBe("Not imported. Changed.");
    expect(refused.announcement!.seq).toBeGreaterThan(asked.announcement!.seq);
    expect(run([{ type: "applyFailed", message: "boom" }], asked).announcement?.text).toBe("Import not confirmed. boom");
    expect(run([{ type: "applySucceeded", submitted: "t", message: "Imported: 1." }], asked).announcement?.text).toBe(
      "Imported: 1.",
    );
  });

  it("a confirmation answered at one revision does not authorize the same plan at another", () => {
    const asked = run([{ ...ASK, key: boundConfirmationKey("A", "r1")! }], checked("t"));
    expect(confirmationShown(asked, boundConfirmationKey("A", "r1"))).toBe(true);
    // Same plan key, newer revision: no effect has run yet, but the answer is already void.
    expect(confirmationShown(asked, boundConfirmationKey("A", "r2"))).toBe(false);
    expect(confirmationSatisfied(asked, boundConfirmationKey("A", "r2"))).toBe(false);
    expect(boundConfirmationKey(null, "r2")).toBeNull();
  });

  it("a confirmation answered for one plan does not authorize another", () => {
    const asked = run([{ ...ASK, key: "A" }], checked("t"));
    expect(confirmationShown(asked, "A")).toBe(true);
    expect(confirmationSatisfied(asked, "A")).toBe(true);
    // Another device added a label: the plan's key changed while the answer stood.
    expect(confirmationShown(asked, "B")).toBe(false);
    expect(confirmationSatisfied(asked, "B")).toBe(false);
    expect(confirmationSatisfied(checked("t"), "A")).toBe(false);
    expect(confirmationSatisfied(checked("t"), null)).toBe(true);
    expect(confirmationShown(asked, null)).toBe(false);
  });

  it("the key follows the affected profiles, not only the wording", () => {
    const doc = imported([{ id: "work", name: "Work" }]);
    const before = planImport([], doc, "merge", new Set());
    const after = planImport([], doc, "merge", new Set(["work"]));
    if (!before.ok || !after.ok) throw new Error("plan");
    expect(confirmationKey(before, "merge")).toBeNull();
    expect(confirmationKey(after, "merge")).not.toBeNull();
    const renamed = planImport([], imported([{ id: "other", name: "Work" }]), "merge", new Set(["other"]));
    if (!renamed.ok) throw new Error("plan");
    expect(confirmationText(renamed, "merge")).toBe(confirmationText(after, "merge"));
    expect(confirmationKey(renamed, "merge")).not.toBe(confirmationKey(after, "merge"));
  });

  it("a list change clears a failed export's message too", () => {
    const failed = run([{ type: "exportFailed", message: "bad profile" }]);
    expect(failed.exportError).toBe("bad profile");
    expect(profileIoReducer(failed, { type: "listChanged" }).exportError).toBeNull();
  });

  it("the editor cannot open while an import is saving", () => {
    expect(editBlocked(run([{ type: "applyStarted" }], checked("t")))).toBe(true);
    expect(editBlocked(checked("t"))).toBe(false);
  });

  it("follows the real loading, error and ready transitions of the settings", () => {
    // The screen's key: the revision while ready, null otherwise.
    const statuses: (string | null)[] = ["r1", null, "r1", null, "r1", "r2"];
    let state = run([ASK], run([{ type: "setMode", mode: "replace" }], checked("keep me")));
    const seen: boolean[] = [];
    for (let i = 1; i < statuses.length; i++) {
      const action = listChangeAction(statuses[i - 1], statuses[i]);
      seen.push(action !== null);
      if (action) state = profileIoReducer(state, action);
      if (i === 1) expect(state.confirming).toBeNull();
    }
    expect(seen).toEqual([true, true, true, true, true]);
    expect(listChangeAction("r1", "r1")).toBeNull();
    expect(state).toMatchObject({ importText: "keep me", mode: "replace" });
    expect(state.checked).not.toBeNull();
  });

  it("the unreadable screen says what happened to a kept import", () => {
    expect(unavailableNotes(initialProfileIoState, "invalid")).toEqual([]);
    const kept = run([{ type: "applyRefused", message: "Not imported. x" }], checked("pasted"));
    const notes = unavailableNotes({ ...kept, importText: "pasted" }, "invalid");
    expect(notes[0]).toBe("Not imported. x");
    expect(notes[1]).toContain("pasted import text is kept");
  });

  it("a reload that resolves into the error state still shows the reload failure", () => {
    // Paseo's reload() is a refetch that does not reject on a network failure; the status decides.
    expect(unavailableNotes(initialProfileIoState, "error")).toEqual([
      "Could not reload the profile settings. Check the connection and try again.",
    ]);
    expect(unavailableNotes(initialProfileIoState, "loading")).toEqual([]);
  });

  it("names the removed-editor message once", () => {
    expect(EDITOR_REMOVED_MESSAGE).toBe("This profile was removed on another device.");
  });
});

describe("CopyQueue", () => {
  it("writes in order, so the last copy asked for is the last written", async () => {
    const written: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const queue = new CopyQueue(async (text) => {
      if (text === "with-env") await gate;
      written.push(text);
    });
    const first = queue.copy("with-env");
    const second = queue.copy("sanitized");
    releaseFirst();
    expect(await first).toBe("superseded");
    expect(await second).toBe("copied");
    expect(written).toEqual(["with-env", "sanitized"]);
  });

  it("reports a failure only for the latest copy and keeps going after one", async () => {
    let fail = true;
    const queue = new CopyQueue(async () => {
      if (fail) throw new Error("denied");
    });
    expect(await queue.copy("a")).toBe("failed");
    fail = false;
    expect(await queue.copy("b")).toBe("copied");
  });
});

describe("CopyQueue lifetime", () => {
  /** A card that copies through whatever queue it is given, as the card does. */
  const copyFrom = (queue: CopyQueue, text: string) => queue.copy(text);

  it("keeps order across a card remount when the screen owns the queue", async () => {
    const written: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const screenQueue = new CopyQueue(async (text) => {
      if (text === "with-env") await gate;
      written.push(text);
    });
    const beforeRemount = copyFrom(screenQueue, "with-env");
    // The card unmounts and a new one mounts; both get the screen's queue.
    const afterRemount = copyFrom(screenQueue, "sanitized");
    releaseFirst();
    expect(await beforeRemount).toBe("superseded");
    expect(await afterRemount).toBe("copied");
    expect(written).toEqual(["with-env", "sanitized"]);
  });

  it("a queue created per card does not order writes across a remount", async () => {
    const written: string[] = [];
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve));
    const write = async (text: string) => {
      if (text === "with-env") await gate;
      written.push(text);
    };
    const first = copyFrom(new CopyQueue(write), "with-env");
    const second = copyFrom(new CopyQueue(write), "sanitized");
    releaseFirst();
    await Promise.all([first, second]);
    expect(written).toEqual(["sanitized", "with-env"]);
  });
});

describe("onHost", () => {
  it("keeps only workspaces of the given host, so another host's label cannot revive an id", () => {
    const workspaces = [
      { hostId: "a", labels: ["profile:work"] },
      { hostId: "b", labels: ["profile:play"] },
    ];
    const kept = workspaces.filter(onHost("a"));
    expect(profileIdsInUse(kept.map((w) => w.labels))).toEqual(new Set(["work"]));
  });
});

describe("removal and import wiring", () => {
  it("tells the user why Apply waits for a removal", () => {
    expect(applyBlockReason(initialProfileIoState, { editing: false, removing: true, nothingToChange: false })).toBe(
      "Wait for the profile removal to finish.",
    );
  });
});
