import { describe, expect, it } from "vitest";
import {
  ALL_PROFILES,
  UNASSIGNED,
  activeSettings,
  assignmentPlan,
  recentSettings,
  profileIdsInUse,
  profileOf,
  resolveActive,
  uniqueProfileId,
} from "../shared/profiles";

describe("assignmentPlan", () => {
  it("adds the target and removes the old label", () => {
    expect(assignmentPlan(["profile:home", "x"], "work")).toEqual({
      add: "profile:work",
      remove: ["profile:home"],
    });
  });
  it("removes every stray profile label left by concurrent assignments", () => {
    expect(assignmentPlan(["profile:home", "profile:work"], "work")).toEqual({
      add: null,
      remove: ["profile:home"],
    });
  });
  it("clears all profile labels for none", () => {
    expect(assignmentPlan(["profile:home", "profile:work", "y"], null)).toEqual({
      add: null,
      remove: ["profile:home", "profile:work"],
    });
  });
  it("is a no-op when already assigned", () => {
    expect(assignmentPlan(["profile:work"], "work")).toEqual({ add: null, remove: [] });
  });
  it("agrees with profileOf after applying", () => {
    const plan = assignmentPlan(["profile:a", "profile:b"], "c");
    const after = ["profile:a", "profile:b"].filter((l) => !plan.remove.includes(l));
    if (plan.add) after.push(plan.add);
    expect(profileOf(after)).toBe("c");
  });
});

describe("uniqueProfileId", () => {
  it("avoids existing ids and ids still on workspaces", () => {
    const taken = [...["home"], ...profileIdsInUse([["profile:work"], ["profile:work-2"]])];
    expect(uniqueProfileId("Work", taken)).toBe("work-3");
    expect(uniqueProfileId("Home", taken)).toBe("home-2");
    expect(uniqueProfileId("Play", taken)).toBe("play");
  });
});

describe("resolveActive", () => {
  const profiles = [{ id: "home" }];
  it("keeps a valid choice", () => {
    expect(resolveActive("home", profiles)).toBe("home");
    expect(resolveActive(UNASSIGNED, profiles)).toBe(UNASSIGNED);
  });
  it("falls back to all when the profile was removed", () => {
    expect(resolveActive("work", profiles)).toBe(ALL_PROFILES);
  });
});

describe("the Recent limit", () => {
  const schema = (settings: any) => settings.schema as import("zod").ZodType<any>;

  it("has its own document, so a bad value cannot stop the selected profile from loading", () => {
    expect(schema(recentSettings).safeParse({}).data).toEqual({ limit: 5 });
    expect(schema(recentSettings).safeParse({ limit: 101 }).success).toBe(false);
    expect(schema(recentSettings).safeParse({ limit: 0 }).success).toBe(false);
    expect(schema(activeSettings).safeParse({ active: "work", recentLimit: 101 }).success).toBe(true);
  });

  it("is its own device document", () => {
    expect(recentSettings.id).toBe("recent");
    expect(recentSettings.id).not.toBe(activeSettings.id);
    expect(recentSettings.scope).toBe("device");
  });

  it("is not a field of the document a 0.2.1 client rewrites", () => {
    expect(Object.keys(schema(activeSettings).parse({}))).not.toContain("recentLimit");
  });
});
