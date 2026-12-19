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
    // Wiring only: the decisions themselves are tested as functions in profile-io-state.test.ts.
    expect(card).toMatch(/!confirmationSatisfied\(io, key\)\) return/);
    expect(card).toMatch(
      /\) : io\.includeEnv \? \(\s*<Text accessibilityRole="alert"[^>]*>\s*On: the text will contain every environment value in plain text, including API keys/,
    );
  });

  it("clears the submitted text when the actual apply succeeds", () => {
    expect(read("client/profile-io.tsx")).toMatch(
      /if \(outcome\.status === "saved"\) \{\s*dispatch\(\{ type: "applySucceeded", submitted, message: importedSummary\(okPlan, mode\) \}\)/,
    );
  });

  it("the confirmation buttons are wired to the controller and to cancel", () => {
    const card = read("client/profile-io.tsx");
    // Apply asks first when there is a confirmation text, else applies.
    expect(card).toMatch(/label=\{applyLabel\}[\s\S]*?type: "requestConfirm", key, announce: confirmation[\s\S]*?: void apply\(\)/);
    // The confirm button applies; Cancel drops the answer.
    expect(card).toMatch(/label=\{confirmLabel\}[^>]*onPress=\{\(\) => void apply\(\)\}/);
    expect(card).toMatch(/label="Cancel"[^>]*onPress=\{\(\) => dispatch\(\{ type: "cancelConfirm" \}\)\}/);
  });

  it("removals are counted, the unreadable screen scrolls, and the card shows why Apply waits", () => {
    const screen = read("client/manage.tsx");
    const card = read("client/profile-io.tsx");
    expect(screen).toMatch(/const removing = removals > 0/);
    expect(screen).toMatch(/setRemovals\(\(count\) => count \+ 1\)\s*;\s*try \{\s*await removeProfile\(id\);\s*\} finally \{\s*(?:endRemoval\(\);\s*)?setRemovals\(\(count\) => count - 1\)/);
    expect(screen).toMatch(/<ScrollView contentContainerStyle=\{styles\.body\}[^>]*>\s*<Text style=\{styles\.h\}>Profile settings are unreadable/);
    expect(card).toMatch(/\(editing \|\| removing\) && blocked \? <Text style=\{muted\}>\{blocked\}<\/Text>/);
    // Try again has the same 44 point target as the other buttons; label revival looks at this host only.
    expect(screen).toMatch(/style=\{\[styles\.button, \{ minHeight: 44[^}]*\}\]\}\s*>\s*<Text style=\{styles\.buttonText\}>Try again/);
    expect(screen).toMatch(/useWorkspaces\(\{ where: onHost\(host\.id\)/);
    // The card receives the queue; it does not build one that a remount would lose.
    expect(card).not.toMatch(/new CopyQueue/);
    expect(screen).toMatch(/copies=\{copies\.current\}/);
  });

  it("the screen cancels confirmation on list change or editor open, and leaves a removed editor", () => {
    const source = read("client/manage.tsx");
    expect(source).toMatch(/listChangeAction\([\s\S]*dispatchIo\(change\)/);
    expect(source).toMatch(/dispatchIo\(\{ type: "editorOpened" \}\)/);
    expect(source).toMatch(/resolveEditing\(editing, profileIds\) === null[\s\S]*setEditing\(null\)/);
  });

  it("the screen wires the round-two fixes", () => {
    const screen = read("client/manage.tsx");
    const card = read("client/profile-io.tsx");
    // No whole-list serialization on render; the revision identifies the list.
    expect(screen).not.toMatch(/JSON\.stringify/);
    expect(screen).toMatch(/profilesKey = state\.status === "ready" \? state\.revision : null/);
    expect(screen).toMatch(/listChangeAction\(previousKey\.current, profilesKey\)/);
    // The editor: blocked while importing, leaves with a message, saves through the shared mapping.
    expect(screen).toMatch(/function startEdit[\s\S]*?editBlocked\(io\)/);
    expect(screen).toMatch(/setEditing\(null\);\s*(?:setTyping\(false\);\s*)?setAddMessage\(EDITOR_REMOVED_MESSAGE\)/);
    expect(screen).toMatch(/editedProfile\(live, \{ name: editName, envText, providers \}\)/);
    expect(screen).not.toMatch(/parseEnv/);
    // The unreadable screen keeps the import visible and offers a retry.
    expect(screen).toMatch(/unavailableNotes\(io, state\.status\)/);
    expect(screen).toMatch(/state\.status === "error"/);
    // The card renders its buttons from the confirmation that exists, and drops a stale flag.
    expect(card).toMatch(/confirmationShown\(io, key\)/);
    expect(card).toMatch(/io\.confirming !== null && io\.confirming !== key[\s\S]*cancelConfirm/);
    // Announcements come from the screen, which stays mounted, and a failed retry is caught.
    expect(card).not.toMatch(/AccessibilityInfo/);
    expect(screen).toMatch(/Platform\.OS !== "android"[\s\S]*announceForAccessibility\(io\.announcement\.text\)/);
    // A repeated Check renders new keys, so a live region has fresh content to read out again.
    expect(card).toMatch(/key=\{`\$\{io\.announcement\?\.seq\}:\$\{index\}`\}/);
    expect(card).toMatch(/type: "copied", seq/);
    // A planning error is keyed too, and the confirmation is bound to the revision.
    expect(card).toMatch(/<Text key=\{io\.announcement\?\.seq\}[^>]*>\s*\{plan\.message\}/);
    expect(card).toMatch(/boundConfirmationKey\(confirmationKey\(okPlan, io\.mode\), revision\)/);
    // Import waits for a removal that is still clearing labels.
        expect(screen).toMatch(/removing=\{removing\}/);
    expect(card).toMatch(/applyBlockReason\(io, \{ editing, removing,/);
    // The by-hand fallback points at the text below the message, and the switch hint carries the risk.
    expect(card).toMatch(/Select the text below/);
    expect(card).toMatch(/accessibilityHint=\{[\s\S]*?clipboard history[\s\S]*?trust/);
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
