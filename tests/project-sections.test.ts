import { describe, expect, it } from "vitest";
import { projectSections } from "../client/project-sections";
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
