import { describe, expect, it } from "vitest";
import { projectSections, removalMessage } from "../client/project-sections";
import { profileOfKnown } from "../shared/profiles";
import { ALL_PROFILES, PINNED_WORKSPACES, RECENT_WORKSPACES, UNASSIGNED } from "../shared/profiles";

const profiles = [{ id: "home", name: "Home" }, { id: "work", name: "Work" }];
const workspace = (id: string, hostId = "alto") => ({ kind: "workspace" as const, id, hostId, key: hostId + "/" + id });
const group = (key: string, items: ReturnType<typeof workspace>[]) => ({ key, title: key, color: null, items });
const members = Array.from({ length: 8 }, (_, index) => workspace(String(index)));
const meute = group("alto/meute", members);
const labels = [group("home", members.slice(0, 3))];

describe("project sections", () => {
  it("places all eight meute workspaces in Home even when five have no label", () => {
    const other = group("other/meute", [workspace("0", "other")]);
    expect(projectSections([meute, other], labels, profiles, ALL_PROFILES, true)).toEqual([
      { ...profiles[0], count: 8, groups: [meute] },
      { id: UNASSIGNED, name: "Unassigned", count: 1, groups: [other] },
    ]);
  });
  it("keeps a mixed project together and visible through either assigned profile", () => {
    const mixed = [...labels, group("work", members.slice(3, 4))];
    for (const active of [ALL_PROFILES, "home", "work"]) {
      expect(projectSections([meute], mixed, profiles, active, true)).toMatchObject([
        { name: "Multiple profiles", count: 8, groups: [meute] },
      ]);
    }
  });
  it("keeps the project tree out of Pinned and Recent", () => {
    for (const active of [PINNED_WORKSPACES, RECENT_WORKSPACES]) {
      expect(projectSections([meute], [], profiles, active, true)).toEqual([]);
    }
  });
});

describe("removalMessage", () => {
  it("states the grouping rule on success", () => {
    const text = removalMessage(2, 0);
    expect(text).toContain("Cleared the profile label from 2 workspace(s)");
    expect(text).toContain("profile its workspaces still carry");
    expect(text).toContain("Unassigned when none carries one");
  });
  it("says a failed label is ignored, not that it still groups", () => {
    const text = removalMessage(3, 1);
    expect(text).toContain("could not be cleared from 1 of 3");
    expect(text).toContain("ignores it");
    expect(text).not.toContain("stay grouped");
  });
  it("matches projectSections: a label of a removed profile is ignored", () => {
    const kept = [{ id: "work", name: "Work" }];
    const a = group("p", [workspace("1"), workspace("2")]);
    const sections = projectSections([a], [group("home", [workspace("1")]), group("work", [workspace("2")])], kept, ALL_PROFILES, true);
    expect(sections.map(section => section.id)).toEqual(["work"]);
  });
});

describe("a workspace that carries a removed and a live profile", () => {
  it("belongs to the live one", () => {
    const known = new Set(["work"]);
    expect(profileOfKnown(["profile:home", "profile:work"], known)).toBe("work");
    expect(profileOfKnown(["profile:home"], known)).toBeNull();
  });
  it("names the Multiple profiles section in its message", () => {
    expect(removalMessage(1, 0)).toContain("Multiple profiles");
  });
});
