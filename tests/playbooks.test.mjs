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
