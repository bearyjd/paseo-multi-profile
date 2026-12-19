import { describe, expect, it } from "vitest";
import {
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
  reportOperationError,
  shouldResetRows,
  temporaryAfterChange,
  workspaceMatches,
} from "../client/sidebar-filter";
import { assignProfile } from "../client/assign";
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
  it("2000 workspaces stay fast with and without a needle", () => {
    const big = Array.from({ length: 2000 }, (_, i) => snap(String(i), `ws-${i}`, `project-${i % 50}`));
    for (const needle of [null, "ws-19"]) {
      const start = Date.now();
      keepSet(big, needle);
      expect(Date.now() - start).toBeLessThan(50);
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
  it("drops the temporary set on a text or chip change only", () => {
    const temp = new Set(["g:a"]);
    const same = { text: "x", active: "home" };
    expect(temporaryAfterChange(temp, same, same)).toBe(temp);
    expect(temporaryAfterChange(temp, same, { ...same, text: "xy" }).size).toBe(0);
    expect(temporaryAfterChange(temp, same, { ...same, active: "work" }).size).toBe(0);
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
  it("reports a partial assign failure outside the row and keeps the added label", async () => {
    const calls: string[] = [];
    const handle = {
      async setLabel(label: string, options: { assigned: boolean }) {
        calls.push(`${options.assigned ? "+" : "-"}${label}`);
        if (!options.assigned) throw new Error("remove failed");
      },
    };
    const reported: Array<string | null> = [];
    await expect(assignProfile(handle, ["profile:home"], "work")).rejects.toThrow("remove failed");
    expect(calls[0]).toMatch(/^\+/);
    await assignProfile(handle, ["profile:home"], "work").catch((cause) =>
      reportOperationError((message) => reported.push(message), cause),
    );
    expect(reported).toEqual(["remove failed"]);
    reportOperationError((message) => reported.push(message), "plain");
    expect(reported.at(-1)).toBe("plain");
  });
});
