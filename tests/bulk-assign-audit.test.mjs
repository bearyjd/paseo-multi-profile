import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The same pattern CI greps for under client/, comments included.
const audit = /document\.|window\.|localStorage|navigator\.|className=|onClick=/;

describe("source audit", () => {
  for (const file of [
    "client/bulk-assign.ts",
    "client/assign-lock.ts",
    "client/bulk-assign-ui.tsx",
    "client/manage.tsx",
  ]) {
    it(`${file} has none of the audited tokens`, () => {
      expect(readFileSync(new URL(`../${file}`, import.meta.url), "utf8")).not.toMatch(audit);
    });
  }
});

it("routes the row and project toggle handlers through the selection update that closes confirmation", () => {
  const ui = readFileSync(new URL("../client/bulk-assign-ui.tsx", import.meta.url), "utf8");
  expect(ui).toMatch(/const select = \(keys: ReadonlySet<string>\) => setPick\(pickKeys\(hostId, keys\)\)/);
  expect(ui).toMatch(/toggleItem\(key: string\) \{\s*if \(!running\) select\(toggleKey\(selected, key\)\)/);
  expect(ui).toMatch(/toggleProject\(projectKey: string\) \{\s*if \(!running\) select\(toggleProject\(selected, allItems, projectKey\)\)/);
});
