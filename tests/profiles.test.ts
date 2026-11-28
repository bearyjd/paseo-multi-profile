import { describe, expect, it } from "vitest";
import {
  ALL_PROFILES,
  UNASSIGNED,
  assignmentPlan,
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
