// Static checks on playbooks/*.yaml that the plugin's own validator does not make.
import { accessSync, constants, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const dir = fileURLToPath(new URL("../playbooks/", import.meta.url));
const playbooks = readdirSync(dir)
  .filter((name) => name.endsWith(".yaml"))
  .map((name) => ({ name, doc: parse(readFileSync(dir + name, "utf8")) }));
const steps = playbooks.flatMap(({ name, doc }) => (doc.steps ?? []).map((step) => ({ name, step })));
const inputNames = (inputs) => (Array.isArray(inputs) ? inputs : Object.keys(inputs ?? {})).map((n) => n.toUpperCase());

describe("playbooks", () => {
  it("find playbooks", () => expect(playbooks.length).toBeGreaterThan(0));

  // A comma ends a value in a flow mapping, so `{ label: Commit, push }` silently becomes
  // { label: "Commit", push: null } and the button reads "Commit".
  it("give gate choices and transitions only the keys they know", () => {
    const stray = [];
    for (const { name, step } of steps) {
      for (const [id, choice] of Object.entries(step.gate?.choices ?? {})) {
        for (const key of Object.keys(choice ?? {})) {
          if (!["label", "comment", "color"].includes(key)) stray.push(`${name} ${step.id}.${id}: ${key}`);
        }
      }
    }
    expect(stray).toEqual([]);
  });

  // The restore cannot be made atomic without paseo support: the limit has to stay written down
  // where the person starting the run reads it, and next to the code.
  it("state the restore's check-then-update window as a known limit", () => {
    const live = playbooks.find(({ name }) => name === "live-test.yaml");
    expect(live.doc.description).toMatch(/Known limit\./);
    expect(live.doc.description).toMatch(/separate calls/);
    expect(live.doc.description).toMatch(/compare-and-swap/);
    const script = readFileSync(dir + "scripts/install-plugin.sh", "utf8");
    expect(script).toMatch(/Known limit:/);
    expect(script).toMatch(/compare-and-swap/);
    expect(script).not.toMatch(/never overwrites/);
  });

  // The review the release playbook accepts is exactly what the prompt, the description and the changelog say, and the
  // reviewer is asked to stay under the size the plugin can hand to the next step as one environment variable.
  it("state the release review rules exactly and the reviewer's size cap", () => {
    const release = playbooks.find(({ name }) => name === "release.yaml").doc;
    const review = release.steps.find((step) => step.id === "review").role.prompt.replace(/\s+/g, " ");
    const description = release.description.replace(/\s+/g, " ");
    const changelog = readFileSync(dir + "../CHANGELOG.md", "utf8");
    const exact = /case, at most one trailing full stop or exclamation mark, and surrounding bold, italic, heading or quote markers are ignored/;
    for (const [name, text] of [["prompt", review], ["description", description], ["CHANGELOG.md", changelog]]) {
      expect(text, name).toMatch(exact);
      expect(text, name).not.toMatch(/case, punctuation and Markdown are ignored/);
      expect(text, name).not.toMatch(/case, a trailing full stop/);
    }
    expect(review).toMatch(/at most 20 numbered objections, each at most 600 characters/);
    expect(description).toMatch(/at most 20 numbered objections of at most 600 characters each/);
    expect(description).toMatch(/environment variable/);
    expect(description).toMatch(/guidance in the reviewer prompt, not enforced/);
    expect(changelog).toMatch(/at most 20 numbered objections of at most 600 characters each/);
  });

  // What the release and live-test descriptions and the changelog promise about the prepare step's checks.
  it("document the prepare guard, the strict and fork comparisons and the tag rule", () => {
    const release = playbooks.find(({ name }) => name === "release.yaml").doc.description;
    const live = playbooks.find(({ name }) => name === "live-test.yaml").doc.description;
    const changelog = readFileSync(dir + "../CHANGELOG.md", "utf8");
    expect(release).toMatch(/imports scripts\/lib helpers only after checking/);
    expect(release).toMatch(/malicious helper/);
    expect(release).toMatch(/file modes are unchanged/);
    expect(live).toMatch(/tip of origin\/main/);
    expect(live).toMatch(/tag on origin is accepted even when no branch contains its commit/);
    expect(changelog).toMatch(/compare with the tip of origin\/<base>/);
    expect(changelog).toMatch(/compare with the fork point/);
    expect(changelog).toMatch(/skip-worktree/);
    expect(changelog).toMatch(/lease on the commit this run prepared/);
    expect(changelog).toMatch(/1000 or more pull requests/);
    expect(changelog).toMatch(/type change/);
  });

  const text = (name) => playbooks.find((p) => p.name === name).doc.description.replace(/\s+/g, " ");
  const step = (name, id) => playbooks.find((p) => p.name === name).doc.steps.find((s) => s.id === id);

  // The limits that are accepted, not fixed, stay written down where the person starting a run reads them.
  it("state the known limits of the ship playbook (CI matched by display names, repository pinned, strict and fork guards)", () => {
    const ship = text("ship.yaml");
    expect(ship).toMatch(/matched by those display names only/);
    expect(ship).toMatch(/known limit, another workflow that uses the same names \(CI \/ check\) could satisfy it/);
    expect(ship).toMatch(/Every check of the pull request is counted, and one of unknown shape never counts as passed/);
    expect(ship).toMatch(/recorded at the approval \(approved_repo\), and publish and merge refuse if origin points elsewhere by then/);
    expect(ship).toMatch(/strict guard \(snapshot\) and the fork guard \(publish\) can disagree about the same approved tree/);
    expect(ship).toMatch(/such a branch must be rebased onto the base/);
  });

  it("state the known limits of the release playbook (an undo lease pinned after release.mjs returns, the return to main)", () => {
    const release = text("release.yaml");
    expect(release).toMatch(/pinned to the release branch tip read right after release\.mjs returns/);
    expect(release).toMatch(/so a push to that branch in that instant would be pinned too \(a known limit\)/);
    expect(release).toMatch(/left the checkout on the release branch switches back to main first, but only when the tree is clean and the branch tip is a single commit on the audited main; any other state is refused/);
  });

  // CI is matched by display names (check, workflow CI) with no lookup of the workflow file: nothing of the removed
  // workflow-path check may be left in a playbook, a script, the changelog or the harness' fakes.
  it("keep nothing of the removed workflow-path check, and no gh api call or dropping jq operator in the CI predicate", () => {
    const removed = [["required", "workflow", "path"].join("_"), ["REQUIRED", "WORKFLOW", "PATH"].join("_")];
    const files = [...readdirSync(dir).filter((n) => n.endsWith(".yaml")).map((n) => dir + n), ...readdirSync(dir + "scripts").map((n) => dir + "scripts/" + n), dir + "../CHANGELOG.md", dir + "../tests/playbook-scripts/bin/gh"];
    const found = files.filter((file) => removed.some((word) => readFileSync(file, "utf8").includes(word)));
    expect(found).toEqual([]);
    expect(readFileSync(dir + "../CHANGELOG.md", "utf8")).not.toMatch(/workflow path|workflow at|workflow run behind/i);
    const ci = readFileSync(dir + "scripts/ci-lib.sh", "utf8").split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
    expect(ci).not.toMatch(/\bgh\s+api\b/);
    expect(ci).not.toMatch(/capture\(/);
    // A jq `?` that swallows an error or drops an entry: `[]?`, `.field?`, `)?`.
    expect(ci).not.toMatch(/\[\]\?|\)\?|\.[A-Za-z_]+\?/);
    for (const name of ["wait-ci.sh", "merge-pr.sh"]) expect(readFileSync(dir + "scripts/" + name, "utf8")).not.toMatch(/\bgh\s+api\b/);
  });

  it("pin the repository of the approval: snapshot records approved_repo, publish and merge receive it", () => {
    expect(Object.keys(step("ship.yaml", "snapshot").outputs)).toContain("approved_repo");
    expect(inputNames(step("ship.yaml", "publish").inputs)).toContain("APPROVED_REPO");
    expect(inputNames(step("ship.yaml", "merge").inputs)).toContain("APPROVED_REPO");
    for (const script of ["publish.sh", "merge-pr.sh"]) expect(readFileSync(dir + "scripts/" + script, "utf8")).toMatch(/PLAYBOOK_INPUT_APPROVED_REPO:\?/);
    expect(readFileSync(dir + "scripts/snapshot.sh", "utf8")).toMatch(/approved_repo/);
  });

  it("pin the repository in the release playbook too: prepare records approved_repo and the merge receives it", () => {
    expect(Object.keys(step("release.yaml", "prepare").outputs)).toContain("approved_repo");
    expect(inputNames(step("release.yaml", "merge").inputs)).toContain("APPROVED_REPO");
    expect(readFileSync(dir + "scripts/release-prepare.sh", "utf8")).toMatch(/approved_repo: \$repo/);
    expect(text("release.yaml")).toMatch(/recorded when the release pull request is opened or adopted \(approved_repo\), and the merge refuses if origin points elsewhere by then/);
  });

  // The install step must know the ref that was requested, not only the commit resolve-ref.sh made of it: a tag-only
  // commit is installable only through the tag.
  it("hand the requested ref to the install step of live-test", () => {
    const install = step("live-test.yaml", "install");
    expect(install.inputs.requested_ref).toBe("{{ playbook.inputs.ref }}");
    expect(install.inputs.ref).toBe("{{ steps.resolve.outputs.commit }}");
    expect(readFileSync(dir + "scripts/install-plugin.sh", "utf8")).toMatch(/PLAYBOOK_INPUT_REQUESTED_REF/);
    // resolve-ref.sh and install-plugin.sh share one function: they cannot disagree.
    expect(readFileSync(dir + "scripts/resolve-ref.sh", "utf8")).toMatch(/resolve_ref/);
    expect(readFileSync(dir + "scripts/install-plugin.sh", "utf8")).toMatch(/resolve_ref/);
  });

  it("only name scripts that exist and are executable", () => {
    const bad = [];
    for (const { name, step } of steps) {
      if (!step.script) continue;
      const file = `${dir}scripts/${step.script.run}`;
      try { accessSync(file, constants.X_OK); } catch { bad.push(`${name} ${step.id}: ${step.script.run}`); }
    }
    expect(bad).toEqual([]);
  });

  // The environment variable a script requires (${PLAYBOOK_INPUT_X:?}) must be an input of its step.
  it("give every script step the inputs its script requires", () => {
    const missing = [];
    for (const { name, step } of steps) {
      if (!step.script) continue;
      const text = readFileSync(`${dir}scripts/${step.script.run}`, "utf8");
      const provided = inputNames(step.inputs);
      for (const [, variable] of text.matchAll(/PLAYBOOK_INPUT_([A-Z0-9_]+):\?/g)) {
        if (!provided.includes(variable)) missing.push(`${name} ${step.id}: ${variable}`);
      }
    }
    expect(missing).toEqual([]);
  });

  // A rework.md left in the feature directory would make every later build start as a rework.
  it("make the builder consume rework.md so it applies to one pass", () => {
    const build = playbooks.find(({ name }) => name === "build-feature.yaml").doc;
    const prompt = build.steps.find((step) => step.id === "build").role.prompt;
    expect(prompt).toContain("rework.md");
    expect(prompt).toContain("rework.applied.md");
    // A move, not a copy, and the last thing the builder does: a crash before it keeps the feedback.
    expect(prompt).toMatch(/last step[\s\S]*move\s+\{\{ inputs\.spec_dir \}\}\/rework\.md to\s+\{\{ inputs\.spec_dir \}\}\/rework\.applied\.md/);
    expect(prompt).toMatch(/Do not move it earlier/);
    expect(prompt).not.toMatch(/\bcopy\s+\{\{ inputs\.spec_dir \}\}\/rework\.md/i);
  });

  it("let the builder role make that one move and nothing else outside the plan", () => {
    const text = readFileSync(`${dir}roles/builder/instructions.md`, "utf8");
    expect(text).toMatch(/touch files outside the plan[\s\S]*exception[\s\S]*move[\s\S]*rework\.md to rework\.applied\.md/);
    expect(text).toMatch(/Never create or edit either file/);
  });

  it("tell the human to remove rework.md when abandoning a rework", () => {
    const build = playbooks.find(({ name }) => name === "build-feature.yaml").doc;
    const gate = build.steps.find((step) => step.id === "accept_gate").gate.question;
    expect(gate).toMatch(/decide not to rework, delete it/);
  });
});
