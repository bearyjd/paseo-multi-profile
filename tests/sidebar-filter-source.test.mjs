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
  it("routes header taps while filtering through nextCollapse, not toggle", () => {
    expect(view).toContain("nextCollapse(");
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
});
