import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("sidebar filter sources", () => {
  const forbidden = /document\.|window\.|localStorage|navigator\.|className=|onClick=/;
  const view = readFileSync(new URL("../client/sidebar-view.tsx", import.meta.url), "utf8");
  const filter = readFileSync(new URL("../client/sidebar-filter.ts", import.meta.url), "utf8");
  it("passes the mobile safety audit, comments included", () => {
    expect(view).not.toMatch(forbidden);
    expect(filter).not.toMatch(forbidden);
  });
  it("routes header taps through headerAction, not toggle", () => {
    expect(view).toContain("headerAction(");
    expect(view).toMatch(/const onHeader = /);
    const headers = view.match(/onToggle=\{\(\) => ([A-Za-z]+)\(/g) ?? [];
    expect(headers.length).toBeGreaterThan(0);
    for (const header of headers) expect(header).toContain("onHeader(");
  });
  it("clears row menu and archive confirmation when the reset token changes", () => {
    expect(view).toMatch(/resetToken/);
    expect(view).toMatch(/useEffect\(\(\) => \{\s*setOpen\(false\);\s*setConfirmArchive\(false\);\s*\}, \[resetToken\]\)/);
    expect(view).toContain("keyboardShouldPersistTaps=\"handled\"");
  });

  const body = (source, name) => {
    const start = source.indexOf(`const ${name} = `);
    expect(start).toBeGreaterThan(-1);
    const open = source.indexOf("{", start);
    let depth = 0;
    for (let i = open; i < source.length; i++) {
      if (source[i] === "{") depth++;
      if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
    }
    throw new Error(`unterminated ${name}`);
  };
  it("saves the collapsed layout only on the saved branch of a header tap", () => {
    const handler = body(view, "onHeader");
    expect(handler).toContain("headerAction(filtering,");
    const saves = handler.split("activeState.save(").length - 1;
    expect(saves).toBe(1);
    const temporary = handler.indexOf('action.kind === "temporary"');
    const returned = handler.indexOf("return;", temporary);
    const save = handler.indexOf("activeState.save(");
    expect(temporary).toBeGreaterThan(-1);
    expect(returned).toBeGreaterThan(temporary);
    expect(save).toBeGreaterThan(returned);
  });
  it("bumps the reset token on a text change and limits by character, not code unit", () => {
    const handler = body(view, "changeText");
    expect(handler).toContain("limitFilterText(next)");
    expect(handler).toMatch(/if \(shouldResetRows\(text, limited\)\) setResetToken\(\(count\) => count \+ 1\);/);
    expect(handler).toContain("setText(limited)");
    expect(view).not.toMatch(/maxLength=/);
    expect(view).not.toMatch(/\.slice\(0, MAX_FILTER_LENGTH\)/);
  });
  it("builds the kept set from the production query and reconciles temporary collapses", () => {
    expect(view).toContain("useWorkspaces({ where: matchWhere(needle) })");
    expect(view).toContain("keysOf(matched)");
    expect(view).toMatch(/setTemporary\(\(state\) => reconcileTemporary\(state, \{ text, active \}\)\)/);
  });
  it("runs every row operation through the view-level guard and keeps no row-local busy state", () => {
    expect(view).toContain("runGuarded({");
    expect(view).not.toMatch(/setPinning|assignProfile\(paseo[^)]*\)\s*;\s*\n\s*setOpen/);
    const rows = view.match(/<WorkspaceRow\b[\s\S]*?\/>/g) ?? [];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatch(/busy=\{busyKeys\.has\(reference\.key\)\}[\s\S]*onRun=/);
    expect(view).toContain('onStart: () => setOperationError(null)');
  });
  it("keeps the error text separate from its dismiss button", () => {
    expect(view).toMatch(/role="alert"/);
    expect(view).toMatch(/accessibilityLabel="Dismiss error"/);
    expect(view).not.toContain("(tap to dismiss)");
  });
  it("announces on the count and empty state, not the echoed text", () => {
    expect(view).toContain("announcementSignature(filtering, shown, empty)");
    expect(view).toMatch(/\}, \[signature\]\);/);
  });
});
