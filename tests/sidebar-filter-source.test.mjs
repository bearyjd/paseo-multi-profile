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
    expect(view).toMatch(/useEffect\(\(\) => \{\s*epoch\.current \+= 1;\s*setOpen\(false\);\s*setConfirmArchive\(false\);\s*\}, \[resetToken\]\)/);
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
    const applied = handler.indexOf("setTemporary({ set: action.set, context })");
    expect(applied).toBeGreaterThan(temporary);
    expect(applied).toBeLessThan(returned);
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
    expect(view).toContain("const inFlight = useRef(new Set<string>());");
    expect(body(view, "runOperation")).toContain("inFlight: inFlight.current,");
    expect(body(view, "runOperation")).toContain("onChange: () => setBusyKeys(new Set(inFlight.current))");
    expect(view).not.toMatch(/setPinning|assignProfile\(paseo[^)]*\)\s*;\s*\n\s*setOpen/);
    const rows = view.match(/<WorkspaceRow\b[\s\S]*?\/>/g) ?? [];
    expect(rows).toHaveLength(2);
    const guarded = "onRun={(action, label, run) => runOperation(reference.key, label, action, run)}";
    for (const row of rows) {
      expect(row).toMatch(/busy=\{busyKeys\.has\(reference\.key\)\}[\s\S]*onRun=/);
      expect(row).toContain(guarded);
    }
    expect(view.split(guarded).length - 1).toBe(2);
    expect(view.match(/onRun=\{/g) ?? []).toHaveLength(2);
    expect(view).toContain("onStart: () => setOperationErrors(NO_OPERATION_ERRORS)");
    expect(view).toContain("withOperationError(errors, key, message)");
    expect(view).not.toMatch(/useState<string \| null>\(null\)[\s\S]{0,40}operationError\b/);
  });
  it("keeps the error text separate from its dismiss button", () => {
    expect(view).toMatch(/role="alert"/);
    expect(view).toContain("accessibilityLabel={`Dismiss error: ${message}`}");
    expect(view).toMatch(/accessibilityLabel=\{`Dismiss error: \$\{message\}`\}\s*onPress=\{\(\) => setOperationErrors\(\(errors\) => withoutOperationError\(errors, errorKey\)\)\}/);
  });
  it("keeps the footer live region for Android and the status role for desktop", () => {
    expect(view).toMatch(/<Text accessibilityLiveRegion="polite" role="status"[^>]*>\s*\{footer\}/);
  });
  it("bounds the pinned error list so it cannot cover the viewport", () => {
    const at = view.indexOf("operationErrors].map(");
    const before = view.slice(Math.max(0, at - 200), at);
    expect(before).toMatch(
      /<ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style=\{\{ maxHeight: \d+ \}\}>/,
    );
  });
  it("disarms rows whenever the resolved active chip changes, not only on a tap", () => {
    expect(view).toMatch(/useEffect\(\(\) => \{\s*setResetToken\(\(count\) => count \+ 1\);\s*\}, \[active\]\);/);
  });
  it("announces on the count and empty state, not the echoed text", () => {
    expect(view).toContain("announcementSignature(filtering, shown, empty)");
    expect(view).toMatch(/\}, \[signature, typed\]\);/);
    expect(view).toContain("typed={text}");
    expect(view).toContain("shouldAnnounce(spoken.current, signature)");
    expect(view).toContain("if (signature === null) spoken.current = null;");
    // The announcement itself: iOS only, spoken 600 ms after the last change, cancelled by the next.
    expect(view).toMatch(
      /Platform\.OS !== "ios"\) return;\s*const timer = setTimeout\(\(\) => \{\s*spoken\.current = signature;\s*AccessibilityInfo\.announceForAccessibility\(latest\.current\);\s*\}, 600\);\s*return \(\) => clearTimeout\(timer\);/,
    );
  });

  it("passes the reset token to both row render paths and the project header", () => {
    const rows = view.match(/<WorkspaceRow\b[\s\S]*?\/>/g) ?? [];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toContain("resetToken={resetToken}");
    const header = view.match(/<ProjectHeader\b[\s\S]*?\/>/)?.[0] ?? "";
    expect(header).toContain("resetToken={resetToken}");
    expect(view).toMatch(/useEffect\(\(\) => \{\s*setMenu\(false\);\s*\}, \[resetToken\]\)/);
  });
  it("ties a move or archive completion to the menu instance it started in", () => {
    const row = view.slice(view.indexOf("function WorkspaceRow"), view.indexOf("function ProjectHeader"));
    expect(row).toMatch(/epoch\.current \+= 1;\s*setOpen\(false\)/);
    expect(row).toMatch(/async function assign[^]*?setConfirmArchive\(false\);[^]*?onRun\("move"/);
    expect(row).toMatch(/if \(ok && started === epoch\.current\) \{\s*setOpen\(false\);\s*\}/);
    expect(row).toMatch(/async function archive\(\) \{\s*if \(!confirmArchive\) \{\s*setConfirmArchive\(true\);\s*return;\s*\}/);
    expect(row).toContain("if (!ok && started === epoch.current) setConfirmArchive(false)");
    expect(row).not.toMatch(/setOpen\(\(value\)/);
  });
  it("routes archive, move and pin only through the view-level guard", () => {
    const row = view.slice(view.indexOf("function WorkspaceRow"), view.indexOf("function ProjectHeader"));
    for (const call of [".archive()", ".setPinned(", "assignWorkspace("]) {
      const uses = row.split(call).length - 1;
      expect(uses).toBe(1);
      const at = row.indexOf(call);
      const before = row.slice(Math.max(0, at - 160), at);
      expect(before).toMatch(/onRun\(/);
    }
  });
  it("checks the archive result inside the guarded callback", () => {
    expect(view).toContain("throwOnArchiveError(await paseo.workspaces.ref(reference).archive())");
  });
  it("retries a failed Recent settings read only after the previous reload settles", () => {
    expect(view).toMatch(
      /if \(recentState\.status !== "error"\) return;\s*const timer = setTimeout\(\(\) => \{[^]*?recentState\.reload\(\)\.then\(again, again\);\s*\}, 5000\);\s*return \(\) => clearTimeout\(timer\);\s*\}, \[recentState\.status, recentRetry\]\)/,
    );
    expect(view).toMatch(/const again = \(\) => setRecentRetry\(\(count\) => count \+ 1\);/);
    expect(view).not.toMatch(/void recentState\.reload\(\)/);
  });
  it("connects typed text to the displayed results", () => {
    expect(view).toContain("const needle = normalizeFilter(text);");
    expect(view).toContain("useWorkspaces({ where: matchWhere(needle) })");
    expect(view).toContain("const keep = useMemo(() => (needle === null ? null : keysOf(matched)), [needle, matched]);");
    expect(view).toContain("const filtering = needle !== null;");
    expect(view).toContain("const empty = emptyKind(unfilteredShown, shown, needle);");
  });
  it("wires typing to filtering and honors temporary expansion only while filtering", () => {
    expect(view).toMatch(/<TextInput[^>]*onChangeText=\{changeText\}/);
    expect(view).toMatch(/value=\{text\}/);
    // The decision itself is isSectionOpen, tested on real inputs; the view must use it for every section.
    expect(view).toContain("const isOpen = (key: string) => isSectionOpen(filtering, collapsed, filterCollapsed, key);");
    expect(view).not.toMatch(/!collapsed\.has\(|collapsed\.has\(/);
    expect(view).not.toMatch(/\.has\((section|group)Key\)/);
  });
  it("disarms every row and menu when the chip changes, in tree rows as well as lists", () => {
    const handler = body(view, "choose");
    expect(handler).toContain("setResetToken((count) => count + 1)");
    expect(handler).toContain("activeState.save(");
    // Both render paths and the project header listen to that token (checked above).
    expect(view).not.toMatch(/key=\{`\$\{active\}/);
  });
  it("keeps operation errors pinned above the scrolling list", () => {
    expect(view).toContain("stickyHeaderIndices={[0]}");
    const scroll = view.indexOf("<ScrollView");
    const errors = view.indexOf("operationErrors]", scroll);
    const chips = view.indexOf('label="All"', scroll);
    expect(errors).toBeGreaterThan(scroll);
    expect(errors).toBeLessThan(chips);
  });
  it("names the project in failures and in the dismissal label", () => {
    expect(view).toContain("failureLabel(label, workspace.projectDisplayName)");
    expect(view).toContain('onRun("move", failureName');
    expect(view).toContain('onRun("archive", failureName');
    expect(view).toContain('"pin" : "unpin", failureName');
    expect(view).toContain("accessibilityLabel={`Dismiss error: ${message}`}");
  });
  it("derives the rendered tree from the kept set", () => {
    expect(view).toMatch(/const filteredSections = useMemo\(\s*\(\) => \(keep \? filterSections\(sections, keep\) : sections\),\s*\[sections, keep\],\s*\)/);
  });
  it("renders the filtered lists, never the unfiltered ones", () => {
    expect(view).toContain("composeList(recent, recentLimit(recentState), keep)");
    expect(view).toContain("filterRefs(pinned, keep)");
    expect(view).toContain("filteredSections.map(");
    expect(view).not.toMatch(/[^d]sections\.map\(/);
    expect(view).toContain("workspaceList?.map(");
    expect(view).not.toMatch(/recent\.slice\(0, recentLimit\(recentState\)\)\.map|recent\.map\(/);
  });
  it("reads the Active badge from the whole project, not the filtered group", () => {
    expect(view).toContain("unfilteredItems.get(group.key)");
    expect(view).toMatch(/anyActive\(\s*wholeProject,/);
    expect(view).not.toMatch(/group\.items\.some\(\(workspace\)/);
  });
  it("gives the empty-state clear button a 32 px touch target", () => {
    const at = view.indexOf('empty === "filtered"');
    const block = view.slice(at, view.indexOf("</Pressable>", at));
    expect(block).toContain("minHeight: 32");
  });
  it("wires both clear buttons and Escape to clearFilter, which empties the text and refocuses", () => {
    const handler = body(view, "clearFilter");
    expect(handler).toContain('changeText("")');
    expect(handler).toContain("inputRef.current?.focus()");
    const buttons = view.match(/accessibilityLabel="Clear filter"\s*onPress=\{clearFilter\}/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(view).toMatch(/key === "Escape"\) clearFilter\(\)/);
  });
});
