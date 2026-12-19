import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(join(root, path), "utf8");

describe("profile import and export source checks", () => {
  it("the validator uses the stored ProfileSchema and does not repeat the id rule", () => {
    const source = read("shared/profile-io.ts");
    expect(source).toMatch(/import \{[^}]*\bProfileSchema\b[^}]*\} from "\.\/profiles"/);
    expect(source).not.toContain("[a-z][a-z0-9_-]*");
  });

  it("ManageScreen creates the card state before its first status early return", () => {
    const source = read("client/manage.tsx");
    const owner = source.indexOf("useReducer(profileIoReducer");
    const early = source.indexOf("state.status");
    expect(owner).toBeGreaterThan(-1);
    expect(early).toBeGreaterThan(-1);
    expect(owner).toBeLessThan(early);
  });

  it("the card and its state never touch device settings or workspace labels", () => {
    for (const file of ["client/profile-io.tsx", "client/profile-io-state.ts", "shared/profile-io.ts"]) {
      expect(read(file)).not.toMatch(/activeSettings|recentSettings|workspaceHistorySettings|setLabel/);
    }
  });

  it("the card calls the save only through the apply controller", () => {
    expect(read("client/profile-io.tsx")).not.toMatch(/\.save\(/);
  });

  it("the real write adapter saves only profiles, against the plan's revision", () => {
    const source = read("client/manage.tsx");
    const start = source.indexOf("ioWrites.current = {");
    expect(start).toBeGreaterThan(-1);
    const adapter = source.slice(start, source.indexOf("};", start));
    expect(adapter).toContain("state.save({ profiles: next }, revision)");
    expect(adapter).not.toMatch(/Settings|state\.revision/);
    expect(source).toContain("revision={state.revision}");
  });

  it("the card applies through the controller with its revision and guards the press", () => {
    const card = read("client/profile-io.tsx");
    expect(card).toMatch(/controller\.apply\(okPlan\.result, revision\)/);
    expect(card).toMatch(/applyPress\(confirmation\) === "confirm"/);
    expect(card).toMatch(/announcementFor\(io, plan\)/);
    expect(card).toMatch(/io\.includeEnv \?[\s\S]*accessibilityRole="alert"[\s\S]*API keys/);
  });

  it("the screen cancels confirmation on list change or editor open, and leaves a removed editor", () => {
    const source = read("client/manage.tsx");
    expect(source).toMatch(/dispatchIo\(\{ type: "listChanged" \}\)/);
    expect(source).toMatch(/dispatchIo\(\{ type: "editorOpened" \}\)/);
    expect(source).toMatch(/resolveEditing\(editing, profileIds\) === null[\s\S]*setEditing\(null\)/);
  });

  it("client files contain none of the browser-only names the CI audit greps for", () => {
    const pattern = /document\.|window\.|localStorage|navigator\.|className=|onClick=/;
    const walk = (dir) =>
      readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? walk(path) : [path];
      });
    const offenders = walk(join(root, "client")).filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(offenders).toEqual([]);
  });
});
