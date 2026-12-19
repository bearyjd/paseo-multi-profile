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
