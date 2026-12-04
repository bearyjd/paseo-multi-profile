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
    const exact = /case, a trailing full stop or exclamation mark, and surrounding bold, italic, heading or quote markers are ignored/;
    for (const [name, text] of [["prompt", review], ["description", description], ["CHANGELOG.md", changelog]]) {
      expect(text, name).toMatch(exact);
      expect(text, name).not.toMatch(/case, punctuation and Markdown are ignored/);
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
});
