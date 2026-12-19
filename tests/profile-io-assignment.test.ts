import { expect, it } from "vitest";
import { assignProfile, saveImportedProfiles } from "../client/assign";

it("keeps profile imports and workspace assignments from overlapping on a host", async () => {
  let finishAssignment!: () => void;
  const assignment = assignProfile("test-host", {
    setLabel: () => new Promise<void>((resolve) => { finishAssignment = resolve; }),
  }, ["profile:work"], null);
  let saves = 0;
  const save = async () => ++saves;

  await expect(saveImportedProfiles("test-host", save)).rejects.toThrow("Wait");
  expect(saves).toBe(0);
  await expect(saveImportedProfiles("other-host", save)).resolves.toBe(1);
  finishAssignment();
  await assignment;
  await expect(saveImportedProfiles("test-host", async () => {
    await expect(assignProfile("test-host", { setLabel: async () => {} }, [], "work")).rejects.toThrow("Wait");
    return save();
  })).resolves.toBe(2);
});
