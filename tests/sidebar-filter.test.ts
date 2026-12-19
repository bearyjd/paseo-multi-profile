import { describe, expect, it } from "vitest";
import {
  anyActive,
  shouldAnnounce,
  withOperationError,
  withoutOperationError,
  NO_OPERATION_ERRORS,
  composeList,
  displayText,
  emptyKind,
  emptyMessage,
  filterRefs,
  filterSections,
  filterSummary,
  keepSet,
  matchesFilter,
  nextCollapse,
  normalizeFilter,
  recentLimitNote,
  recentLimit,
  announcementSignature,
  describeOperationError,
  headerAction,
  isSectionOpen,
  throwOnArchiveError,
  keysOf,
  limitFilterText,
  matchWhere,
  reconcileTemporary,
  runGuarded,
  failureLabel,
  shouldResetRows,
  workspaceMatches,
} from "../client/sidebar-filter";
import { assignProfile, assignWorkspace } from "../client/assign";
import { projectSections } from "../client/project-sections";
import { ALL_PROFILES, DEFAULT_RECENT_LIMIT, PINNED_WORKSPACES, RECENT_WORKSPACES } from "../shared/profiles";

const ref = (id: string, hostId = "alto") => ({ kind: "workspace" as const, id, hostId, key: `${hostId}/${id}` });
const snap = (id: string, name: string, project: string, extra: Partial<{ title: string | null; background: boolean }> = {}) => ({
  ref: ref(id),
  name,
  title: extra.title ?? null,
  background: extra.background ?? false,
  projectDisplayName: project,
});
const group = (key: string, items: ReturnType<typeof ref>[]) => ({ key, title: key, color: null, items });
const profiles = [{ id: "home", name: "Home" }, { id: "work", name: "Work" }];

describe("normalizeFilter and matchesFilter", () => {
  it("treats blank text as no filter", () => {
    expect(normalizeFilter("")).toBeNull();
    expect(normalizeFilter("  \t ")).toBeNull();
  });
  it("trims and lower-cases", () => {
    expect(normalizeFilter("  Meute ")).toBe("meute");
  });
  it("matches a substring at the start, middle and end", () => {
    for (const needle of ["login", "gin-f", "-fix"]) expect(matchesFilter(needle, "Login-Fix")).toBe(true);
    expect(matchesFilter("zzz", "login-fix")).toBe(false);
  });
  it("does not split words", () => {
    expect(matchesFilter("my app", "my-big-app")).toBe(false);
    expect(matchesFilter("my app", "My App")).toBe(true);
  });
  it("treats regex characters literally", () => {
    for (const needle of [".*", "(", "[", "\\"]) {
      expect(() => matchesFilter(needle, "a.b (c) [d]")).not.toThrow();
    }
    expect(matchesFilter(".*", "abc")).toBe(false);
    expect(matchesFilter("(", "f(x)")).toBe(true);
    expect(matchesFilter("\\", "a\\b")).toBe(true);
  });
  it("equates NFC and NFD but does not fold accents", () => {
    const nfd = "e\u0301";
    expect(matchesFilter(normalizeFilter(nfd)!, "caf\u00e9")).toBe(true);
    expect(matchesFilter(normalizeFilter("caf\u00e9")!, `caf${nfd}`)).toBe(true);
    expect(matchesFilter("e", "\u00e9")).toBe(false);
  });
});

describe("workspaceMatches and keepSet", () => {
  const all = [
    snap("1", "login-fix", "MyAPI"),
    snap("2", "other", "MyAPI"),
    snap("3", "login-bg", "Zed", { background: true }),
    snap("4", "slug", "Zed", { title: "Login page" }),
    snap("5", "login-fix", "Zed", { title: "Unrelated" }),
  ];
  it("keeps a whole project on a project-name match", () => {
    expect([...keepSet(all, "myapi")].sort()).toEqual(["alto/1", "alto/2"]);
  });
  it("keeps only the matching workspace on a label match", () => {
    expect([...keepSet(all, "other")]).toEqual(["alto/2"]);
  });
  it("never keeps a background workspace", () => {
    expect(keepSet(all, "login-bg").size).toBe(0);
    expect(workspaceMatches("zed", all[2])).toBe(false);
  });
  it("prefers the title over the name for the label", () => {
    expect([...keepSet(all, "login page")]).toEqual(["alto/4"]);
    expect(keepSet(all, "slug").size).toBe(0);
    expect(keepSet(all, "login-fix").has("alto/5")).toBe(false);
  });
  it("returns an empty set without a needle", () => {
    expect(keepSet(all, null).size).toBe(0);
  });
  it("a full keep set leaves groups unchanged and in order", () => {
    const g = group("alto/p", [ref("b"), ref("a")]);
    const sections = [{ id: "home", name: "Home", count: 2, groups: [g] }];
    expect(filterSections(sections, new Set(["alto/a", "alto/b"]))).toEqual(sections);
  });
  it("the production query predicate matches what keepSet keeps, with or without a needle", () => {
    for (const needle of [null, "login", "myapi", "zzz"]) {
      const viaQuery = keysOf(all.filter(matchWhere(needle)).map((workspace) => workspace.ref));
      expect([...viaQuery].sort()).toEqual([...keepSet(all, needle)].sort());
    }
    expect(all.filter(matchWhere(null))).toEqual([]);
  });
  it("2000 workspaces stay fast through the production predicate, with and without a needle", () => {
    const big = Array.from({ length: 2000 }, (_, i) => snap(String(i), `ws-${i}`, `project-${i % 50}`));
    for (const needle of [null, "ws-19"]) {
      const where = matchWhere(needle);
      const start = Date.now();
      const kept = keysOf(big.filter(where).map((workspace) => workspace.ref));
      expect(Date.now() - start).toBeLessThan(50);
      expect(kept.size).toBe(needle === null ? 0 : 111);
    }
  });
});

describe("filterSections and filterRefs", () => {
  const g1 = group("alto/a", [ref("1"), ref("2"), ref("3")]);
  const g2 = group("alto/b", [ref("4")]);
  const sections = [
    { id: "home", name: "Home", count: 3, groups: [g1] },
    { id: "work", name: "Work", count: 1, groups: [g2] },
  ];
  it("keeps matches under their project with key, title and color unchanged", () => {
    const out = filterSections(sections, new Set(["alto/2"]));
    expect(out).toEqual([
      { id: "home", name: "Home", count: 1, groups: [{ key: "alto/a", title: "alto/a", color: null, items: [ref("2")] }] },
    ]);
  });
  it("drops empty groups and sections and recounts", () => {
    const out = filterSections(sections, new Set(["alto/1", "alto/3"]));
    expect(out).toHaveLength(1);
    expect(out[0].count).toBe(2);
    expect(out[0].groups.every((g) => g.items.length > 0)).toBe(true);
  });
  it("returns nothing for an empty keep set", () => {
    expect(filterSections(sections, new Set())).toEqual([]);
  });
  it("leaves a mixed project under Multiple profiles when decided from unfiltered data", () => {
    const meute = group("alto/meute", [ref("0"), ref("1"), ref("2")]);
    const assignments = [group("home", [ref("0"), ref("1")]), group("work", [ref("2")])];
    const built = projectSections([meute], assignments, profiles, ALL_PROFILES, true);
    const out = filterSections(built, new Set(["alto/0"]));
    expect(out).toMatchObject([{ name: "Multiple profiles", count: 1 }]);
    expect(out[0].groups[0].items).toEqual([ref("0")]);
  });
  it("under a profile chip a mixed project stays whole, so a Work-only match shows under Multiple profiles", () => {
    const meute = group("alto/meute", [ref("0"), ref("1"), ref("2")]);
    const assignments = [group("home", [ref("0"), ref("1")]), group("work", [ref("2")])];
    const keep = keepSet(
      [snap("0", "alpha", "Pack"), snap("1", "beta", "Pack"), snap("2", "login-fix", "Pack")],
      "login",
    );
    const built = projectSections([meute], assignments, profiles, "home", true);
    // The unfiltered Home tree already lists all three, Work workspace included.
    expect(built).toMatchObject([{ name: "Multiple profiles", count: 3 }]);
    const out = filterSections(built, keep);
    expect(out).toMatchObject([{ name: "Multiple profiles", count: 1 }]);
    expect(out[0].groups[0].items).toEqual([ref("2")]);
    // Whatever the filter shows was already shown without it.
    for (const item of out[0].groups[0].items) expect(built[0].groups[0].items).toContainEqual(item);
  });
  it("filterRefs preserves input order", () => {
    const refs = [ref("c"), ref("a"), ref("b")];
    expect(filterRefs(refs, new Set(["alto/b", "alto/c"]))).toEqual([ref("c"), ref("b")]);
  });
});

describe("composeList", () => {
  it("filters after limiting Recent", () => {
    const refs = [ref("1"), ref("2"), ref("3")];
    const keep = new Set(["alto/3"]);
    expect(composeList(refs, 2, keep)).toEqual([]);
    expect(composeList(refs, 2, new Set(["alto/1", "alto/2", "alto/3"]))).toHaveLength(2);
  });
  it("returns the sliced list unfiltered when there is no keep set", () => {
    expect(composeList([ref("1"), ref("2"), ref("3")], 2, null)).toHaveLength(2);
  });
});

describe("copy", () => {
  it("echoes the trimmed display text with its case", () => {
    expect(displayText("  MyAPI  ")).toBe("MyAPI");
    expect(emptyMessage("  MyAPI  ")).toBe('No workspaces match "MyAPI".');
    expect(filterSummary(3, "  MyAPI ", 0)).toBe('3 workspaces match "MyAPI"');
  });
  it("uses singular, background clause and the existing wording", () => {
    expect(filterSummary(3, "api", 0)).toBe('3 workspaces match "api"');
    expect(filterSummary(1, "api", 0)).toBe('1 workspace matches "api"');
    expect(filterSummary(0, "api", 2)).toBe('0 workspaces match "api", 2 background workspaces hidden');
    expect(filterSummary(1, "api", 1)).toBe('1 workspace matches "api", 1 background workspace hidden');
    expect(filterSummary(1, null, 0)).toBe("1 workspace shown");
    expect(filterSummary(4, null, 2)).toBe("4 workspaces shown, 2 background workspaces hidden");
  });
  it("truncates to 40 characters without splitting a surrogate pair", () => {
    const text = "a".repeat(60);
    expect(emptyMessage(text)).toBe(`No workspaces match "${"a".repeat(40)}…".`);
    expect(filterSummary(0, text, 0)).toBe(`0 workspaces match "${"a".repeat(40)}…"`);
    const emoji = "a".repeat(39) + "\u{1F600}\u{1F600}";
    expect(emptyMessage(emoji)).toBe(`No workspaces match "${"a".repeat(39)}\u{1F600}…".`);
    expect(emptyMessage("a".repeat(40))).toBe(`No workspaces match "${"a".repeat(40)}".`);
  });
});

describe("nextCollapse", () => {
  const saved = new Set(["g:a"]);
  it("changes only the temporary set while filtering, and toggles on repeat", () => {
    const one = nextCollapse(true, saved, new Set(), "p:x");
    expect(one.saved).toBe(saved);
    expect([...one.temporary]).toEqual(["p:x"]);
    const two = nextCollapse(true, one.saved, one.temporary, "p:x");
    expect(two.temporary.size).toBe(0);
    expect(two.saved).toBe(saved);
  });
  it("changes the saved set without a filter, as before", () => {
    const temp = new Set<string>();
    const out = nextCollapse(false, saved, temp, "g:a");
    expect(out.saved.size).toBe(0);
    expect(out.temporary).toBe(temp);
    expect([...nextCollapse(false, saved, temp, "g:b").saved].sort()).toEqual(["g:a", "g:b"]);
  });
  it("routes a header tap to one set only", () => {
    const tmp = headerAction(true, saved, new Set(), "p:x");
    expect(tmp).toEqual({ kind: "temporary", set: new Set(["p:x"]) });
    expect(headerAction(false, saved, new Set(["p:y"]), "g:a")).toEqual({ kind: "saved", collapsed: [] });
  });
  it("discards, not just hides, temporary collapses after a text or chip change", () => {
    const first = { set: new Set(["g:a"]), context: { text: "login", active: "home" } };
    expect(reconcileTemporary(first, { text: "login", active: "home" })).toBe(first);
    const typed = reconcileTemporary(first, { text: "loginx", active: "home" });
    expect(typed.set.size).toBe(0);
    // Backspacing to the old text must not bring the old collapse back.
    expect(reconcileTemporary(typed, { text: "login", active: "home" }).set.size).toBe(0);
    const cleared = reconcileTemporary(first, { text: "", active: "home" });
    expect(reconcileTemporary(cleared, { text: "login", active: "home" }).set.size).toBe(0);
    const chip = reconcileTemporary(first, { text: "login", active: "work" });
    expect(reconcileTemporary(chip, { text: "login", active: "home" }).set.size).toBe(0);
  });
});

describe("isSectionOpen", () => {
  const saved = new Set(["p:saved"]);
  const temporary = new Set(["p:temp"]);
  it("reads the saved set when not filtering", () => {
    expect(isSectionOpen(false, saved, temporary, "p:saved")).toBe(false);
    expect(isSectionOpen(false, saved, temporary, "p:temp")).toBe(true);
  });
  it("reads only the temporary set while filtering, so a saved collapse expands", () => {
    expect(isSectionOpen(true, saved, temporary, "p:saved")).toBe(true);
    expect(isSectionOpen(true, saved, temporary, "p:temp")).toBe(false);
  });
});

describe("archive that resolves with an error", () => {
  it("is a failure: the guard reports it and the confirmation stays armed", async () => {
    const inFlight = new Set<string>();
    const errors: string[] = [];
    const ok = await runGuarded({
      inFlight,
      key: "w:1",
      workspaceLabel: "main in Alto",
      action: "archive",
      run: async () => throwOnArchiveError(await Promise.resolve({ archivedAt: null, error: "dirty tree" })),
      onStart: () => {},
      onError: (message) => errors.push(message),
      onChange: () => {},
    });
    expect(ok).toBe(false);
    expect(errors).toEqual(["Could not archive main in Alto: dirty tree"]);
    expect(inFlight.size).toBe(0);
  });
  it("is a success when no error comes back", async () => {
    const ok = await runGuarded({
      inFlight: new Set(),
      key: "w:1",
      workspaceLabel: "x",
      action: "archive",
      run: async () => throwOnArchiveError({ archivedAt: "now", error: null } as { error: string | null }),
      onStart: () => {},
      onError: () => {},
      onChange: () => {},
    });
    expect(ok).toBe(true);
  });
});

describe("emptyKind", () => {
  it("covers initial, filtered and none", () => {
    expect(emptyKind(0, 0, null)).toBe("initial");
    expect(emptyKind(0, 0, "x")).toBe("initial");
    expect(emptyKind(3, 0, "x")).toBe("filtered");
    expect(emptyKind(3, 2, "x")).toBe("none");
    expect(emptyKind(3, 3, null)).toBe("none");
  });
});

describe("recentLimit", () => {
  it("falls back to the default unless settings are ready", () => {
    expect(recentLimit({ status: "loading" })).toBe(DEFAULT_RECENT_LIMIT);
    expect(recentLimit({ status: "invalid" })).toBe(DEFAULT_RECENT_LIMIT);
    expect(recentLimit({ status: "ready", values: { limit: 20 } })).toBe(20);
  });
  it("shows the note only for Recent with a needle while degraded", () => {
    expect(recentLimitNote(RECENT_WORKSPACES, "x", { status: "loading" })).toBe(true);
    expect(recentLimitNote(RECENT_WORKSPACES, null, { status: "loading" })).toBe(false);
    expect(recentLimitNote(PINNED_WORKSPACES, "x", { status: "loading" })).toBe(false);
    expect(recentLimitNote(RECENT_WORKSPACES, "x", { status: "ready" })).toBe(false);
  });
});

describe("row reset and operation errors", () => {
  it("resets rows on any text change", () => {
    expect(shouldResetRows("a", "ab")).toBe(true);
    expect(shouldResetRows("a", "")).toBe(true);
    expect(shouldResetRows("a", "a")).toBe(false);
  });
});

describe("limitFilterText", () => {
  it("keeps 100 characters and does not split a surrogate pair", () => {
    expect(limitFilterText("a".repeat(150))).toBe("a".repeat(100));
    const emoji = "a".repeat(99) + "\u{1F600}" + "b";
    expect(limitFilterText(emoji)).toBe("a".repeat(99) + "\u{1F600}");
    expect(limitFilterText("a".repeat(99) + "\ud83d")).toBe("a".repeat(99));
  });
});

describe("announcementSignature", () => {
  it("changes with the count or the empty state, not with the echoed text", () => {
    expect(announcementSignature(false, 3, "none")).toBeNull();
    expect(announcementSignature(true, 3, "none")).toBe(announcementSignature(true, 3, "none"));
    expect(announcementSignature(true, 3, "none")).not.toBe(announcementSignature(true, 2, "none"));
    expect(announcementSignature(true, 0, "filtered")).not.toBe(announcementSignature(true, 0, "initial"));
  });
});

describe("guarded row operations", () => {
  const deferred = () => {
    let resolve!: () => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<void>((ok, no) => {
      resolve = ok;
      reject = no;
    });
    return { promise, resolve, reject };
  };
  const harness = () => {
    // Mirrors the view: a map of failures that starting any operation resets.
    const state = { inFlight: new Set<string>(), errors: NO_OPERATION_ERRORS, changes: 0 };
    const run = (key: string, workspaceLabel: string, action: string, work: () => Promise<unknown>) =>
      runGuarded({
        inFlight: state.inFlight,
        key,
        workspaceLabel,
        action,
        run: work,
        onStart: () => {
          state.errors = NO_OPERATION_ERRORS;
        },
        onError: (message) => {
          state.errors = withOperationError(state.errors, key, message);
        },
        onChange: () => {
          state.changes += 1;
        },
      });
    return { state, run };
  };

  it("ignores a second operation on the same workspace while the first runs", async () => {
    const { state, run } = harness();
    const labels: string[] = [];
    const handle = {
      async setLabel(label: string, options: { assigned: boolean }) {
        labels.push(`${options.assigned ? "+" : "-"}${label}`);
      },
    };
    const gate = deferred();
    const first = run("alto/1", "login-fix", "move", async () => {
      await gate.promise;
      await assignProfile(handle, ["profile:home"], "work");
    });
    // The guard is owned by the view, so it holds however the row is rendered meanwhile.
    expect(state.inFlight.has("alto/1")).toBe(true);
    const second = await run("alto/1", "login-fix", "move", () => assignProfile(handle, ["profile:home"], "personal"));
    expect(second).toBe(false);
    expect(labels).toEqual([]);
    gate.resolve();
    expect(await first).toBe(true);
    expect(labels).toEqual(["+profile:work", "-profile:home"]);
    expect(state.inFlight.size).toBe(0);
    // Another workspace is never blocked, and the first one is free again.
    expect(await run("alto/2", "other", "pin", async () => {})).toBe(true);
    expect(await run("alto/1", "login-fix", "move", async () => {})).toBe(true);
  });

  it("reports a partial assign failure with the workspace named, without a rollback", async () => {
    const { state, run } = harness();
    const calls: string[] = [];
    const handle = {
      async setLabel(label: string, options: { assigned: boolean }) {
        calls.push(`${options.assigned ? "+" : "-"}${label}`);
        if (!options.assigned) throw new Error("remove failed");
      },
    };
    const ok = await run("alto/1", "login-fix", "move", () => assignProfile(handle, ["profile:home"], "work"));
    expect(ok).toBe(false);
    expect(calls).toEqual(["+profile:work", "-profile:home"]);
    expect([...state.errors.values()]).toEqual(["Could not move login-fix: remove failed"]);
    expect(state.inFlight.size).toBe(0);
  });

  it("clears every error when the next operation starts, but not when one is refused", async () => {
    const { state, run } = harness();
    await run("alto/1", "login-fix", "move", async () => {
      throw new Error("denied");
    });
    expect([...state.errors.values()]).toEqual(["Could not move login-fix: denied"]);
    const gate = deferred();
    // A different workspace starts: the first workspace's error goes too.
    const pending = run("alto/2", "other", "pin", () => gate.promise);
    expect(state.errors.size).toBe(0);
    const refused = await run("alto/2", "other", "pin", async () => {
      throw new Error("never runs");
    });
    expect(refused).toBe(false);
    gate.reject(new Error("later"));
    await pending;
    expect([...state.errors.entries()]).toEqual([["alto/2", "Could not pin other: later"]]);
    await run("alto/1", "login-fix", "unpin", async () => {});
    expect(state.errors.size).toBe(0);
  });

  it("keeps another workspace's error when an operation is refused", async () => {
    const { state, run } = harness();
    const gate = deferred();
    const b = run("alto/b", "b", "pin", () => gate.promise);
    await run("alto/a", "a", "move", async () => {
      throw new Error("denied");
    });
    // B is still running; its onStart already cleared nothing from A's later failure.
    expect([...state.errors.keys()]).toEqual(["alto/a"]);
    expect(await run("alto/b", "b", "pin", async () => {})).toBe(false);
    expect([...state.errors.keys()]).toEqual(["alto/a"]);
    gate.resolve();
    await b;
  });

  it("tells same-named workspaces of different projects apart", async () => {
    const { state, run } = harness();
    await run("alto/1", failureLabel("main", "Alto"), "move", async () => {
      throw new Error("x");
    });
    await run("beta/1", failureLabel("main", "Beta"), "move", async () => {
      throw new Error("x");
    });
    expect([...state.errors.values()]).toEqual(["Could not move main in Beta: x"]);
    const concurrent = harness();
    const gates = [deferred(), deferred()];
    const runs = [
      concurrent.run("alto/1", failureLabel("main", "Alto"), "move", () => gates[0].promise),
      concurrent.run("beta/1", failureLabel("main", "Beta"), "move", () => gates[1].promise),
    ];
    gates[0].reject(new Error("x"));
    gates[1].reject(new Error("x"));
    await Promise.all(runs);
    expect([...concurrent.state.errors.values()]).toEqual([
      "Could not move main in Alto: x",
      "Could not move main in Beta: x",
    ]);
  });

  it("describes a non-Error cause", () => {
    expect(describeOperationError("pin", "x", "plain")).toBe("Could not pin x: plain");
  });
});

describe("per-workspace errors", () => {
  it("keeps one failure per workspace, so a second never hides the first", () => {
    let errors = withOperationError(new Map(), "alto/1", "Could not move a: x");
    errors = withOperationError(errors, "alto/2", "Could not move b: y");
    expect([...errors.values()]).toEqual(["Could not move a: x", "Could not move b: y"]);
  });
  it("clears only the workspace whose operation restarted, without mutating", () => {
    const before = withOperationError(withOperationError(new Map(), "a", "1"), "b", "2");
    const after = withoutOperationError(before, "a");
    expect([...after.keys()]).toEqual(["b"]);
    expect(before.size).toBe(2);
    expect(withoutOperationError(after, "zzz")).toBe(after);
  });
});

describe("announcement dedupe", () => {
  it("speaks a new signature once and never a null one", () => {
    expect(shouldAnnounce(null, "1|none")).toBe(true);
    expect(shouldAnnounce("1|none", "1|none")).toBe(false);
    expect(shouldAnnounce("1|none", "2|none")).toBe(true);
    expect(shouldAnnounce("1|none", null)).toBe(false);
  });
});

describe("anyActive", () => {
  it("reads agent-derived and provider-reported activity of every item given", () => {
    const items = [{ key: "a" }, { key: "b" }];
    expect(anyActive(items, new Set(["b"]), new Set())).toBe(true);
    expect(anyActive(items, new Set(), new Set(["a"]))).toBe(true);
    expect(anyActive(items, new Set(["c"]), new Set(["d"]))).toBe(false);
    expect(anyActive([items[0]], new Set(["b"]), new Set())).toBe(false);
  });
});

it("shares the move guard between the sidebar and the Profiles screen", async () => {
  const reference = { key: "workspace", hostId: "host" };
  let finish!: () => void;
  const first = assignWorkspace(reference, {
    setLabel: () => new Promise<void>((resolve) => { finish = resolve; }),
  }, [], "work");
  const second = { setLabel: async () => { throw new Error("unexpected write"); } };
  await expect(assignWorkspace(reference, second, [], "personal")).rejects.toThrow("already in progress");
  finish();
  await first;
  await expect(assignWorkspace(reference, { setLabel: async () => {} }, [], "personal")).resolves.toBeUndefined();
});
