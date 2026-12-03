// Runs tests/playbook-scripts/harness.sh: every playbook script against a throwaway repository
// with fake gh and paseo commands, then checks what the scripts emitted against the playbooks' YAML.
//
// Without jq or git this suite FAILS, because skipping it would let `npm run check` pass without
// exercising the scripts. Set SKIP_PLAYBOOK_SCRIPTS=1 to skip it on purpose (never in CI).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = fileURLToPath(new URL("..", import.meta.url));
const have = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
const skip = process.env.SKIP_PLAYBOOK_SCRIPTS === "1";
// The environment the scripts run in: without the plugin's own PLAYBOOK_* variables and gh's GH_* and
// GITHUB_* ones. A shipped playbook change sets PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES in the process that
// runs `npm run check`, which would otherwise turn the scripts' refusals off and fail the harness.
const cleanEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PLAYBOOK_|GH_|GITHUB_)/.test(key))),
  ...extra,
});
// A little under the vitest timeout of the harness test, so a hung child is a clear failure of its own.
const harnessTimeout = 290_000;
const scratch = mkdtempSync(join(tmpdir(), "playbook-scripts-"));
// The seed: the repository's tracked and untracked, not ignored, files that exist now.
const makeSeed = (name) => {
  const seed = join(scratch, name);
  mkdirSync(seed);
  const listed = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" });
  expect(listed.status, listed.stderr).toBe(0);
  for (const file of listed.stdout.split("\0").filter(Boolean)) {
    // Listed but deleted, or not a plain file (a directory, a symlink to one): nothing to copy.
    if (!statSync(join(root, file), { throwIfNoEntry: false })?.isFile()) continue;
    mkdirSync(dirname(join(seed, file)), { recursive: true });
    copyFileSync(join(root, file), join(seed, file));
  }
  return seed;
};

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe.skipIf(skip)("playbook scripts", () => {
  it("have the tools the harness needs (jq, git; SKIP_PLAYBOOK_SCRIPTS=1 skips on purpose)", () => {
    expect({ jq: have("jq"), git: have("git") }).toEqual({ jq: true, git: true });
  });

  const results = join(scratch, "results.tsv");
  let output = "";

  it("pass every check of the harness", { timeout: 300_000 }, () => {
    const seed = makeSeed("seed");
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root, seed], {
      cwd: root,
      encoding: "utf8",
      // The parent's variables are removed here and again by the harness itself.
      env: cleanEnv({ HARNESS_RESULTS: results }),
      stdio: ["ignore", "pipe", "pipe"],
      timeout: harnessTimeout,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024 * 1024,
    });
    output = (run.stdout ?? "") + (run.stderr ?? "");
    expect(run.error?.code, `the harness did not finish within ${harnessTimeout} ms and was killed\n${output}`).not.toBe("ETIMEDOUT");
    expect(run.error, String(run.error)).toBeUndefined();
    expect(run.signal, `the harness was killed by ${run.signal}\n${output}`).toBeNull();
    const lines = run.stdout.split("\n");
    expect(lines.filter((line) => line.startsWith("FAIL")), output).toEqual([]);
    expect(lines.some((line) => /^passed \d+ failed 0$/.test(line)), output).toBe(true);
    expect(run.status).toBe(0);
  });

  // `ship` with allow_script_changes=yes sets this in the environment that runs `npm run check`.
  it("pass the harness although the caller allows script changes", { timeout: 300_000 }, () => {
    const seed = makeSeed("seed2");
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root, seed], {
      cwd: root,
      encoding: "utf8",
      // Not cleanEnv: the harness itself must cope with these variables.
      env: { ...process.env, PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES: "yes", GH_TOKEN: "x", GITHUB_TOKEN: "x", PLAYBOOK_INPUT_BASE: "other" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: harnessTimeout,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024 * 1024,
    });
    const out = (run.stdout ?? "") + (run.stderr ?? "");
    expect(run.error, `${run.error}\n${out}`).toBeUndefined();
    const lines = (run.stdout ?? "").split("\n");
    expect(lines.filter((line) => line.startsWith("FAIL")), out).toEqual([]);
    expect(lines.some((line) => /^passed \d+ failed 0$/.test(line)), out).toBe(true);
    expect(run.status).toBe(0);
  });

  // The contract between a script and its playbook step: a successful result carries exactly the
  // outputs the step declares, each a non-empty string (or a number where declared), and an
  // outcome the step knows. A failure outcome and exit codes 1 and 75 (not recorded) are exempt.
  it("emit what the playbooks declare", () => {
    const playbooks = join(root, "playbooks");
    const steps = [];
    for (const name of readdirSync(playbooks).filter((n) => n.endsWith(".yaml"))) {
      const doc = parse(readFileSync(join(playbooks, name), "utf8"));
      for (const step of doc.steps ?? []) if (step.script) steps.push({ playbook: name, step });
    }
    const recorded = readFileSync(results, "utf8").split("\n").filter(Boolean).map((row) => {
      const tab = row.indexOf("\t");
      return { script: row.slice(0, tab), line: row.slice(tab + 1) };
    });
    expect(recorded.length, output).toBeGreaterThan(0);

    // Does a recorded successful result carry exactly the outputs this step declares?
    const fits = (step, result) => {
      const declared = step.outputs ?? {};
      const emitted = Object.keys(result.outputs ?? {}).sort();
      if (JSON.stringify(Object.keys(declared).sort()) !== JSON.stringify(emitted)) return false;
      return Object.entries(declared).every(([key, spec]) => {
        const value = result.outputs[key];
        return spec.type === "number" ? typeof value === "number" : typeof value === "string" && value.length > 0;
      });
    };

    const problems = [];
    const runs = [];
    for (const { script, line } of recorded) {
      let result;
      try { result = JSON.parse(line); } catch { problems.push(`${script}: last line is not JSON: ${line.slice(0, 80)}`); continue; }
      if (line.length >= 3500) problems.push(`${script}: result line is ${line.length} characters`);
      if (result.outcome === "failure") continue;
      const using = steps.filter(({ step }) => step.script.run === script);
      if (using.length === 0) { problems.push(`${script}: no playbook step runs it`); continue; }
      runs.push({ script, result });
      if (!using.some(({ step }) => fits(step, result))) {
        problems.push(`${script}: outputs ${JSON.stringify(Object.keys(result.outputs ?? {}).sort())} fit none of the steps that run it (${using.map((u) => `${u.playbook}:${u.step.id}`).join(", ")}), or hold an empty value`);
      }
      for (const { step } of using) {
        if (result.outcome && step.outcomes && !step.outcomes.includes(result.outcome)) {
          problems.push(`${script}: outcome ${result.outcome} is not one of ${step.outcomes.join("/")} in ${step.id}`);
        }
      }
    }
    expect(problems).toEqual([]);

    // Every script step needs a successful harness run whose result fits that step's own
    // declaration. A script shared by two steps (install and restore) is not covered by a run that
    // fits only one of them: dropping the other's outputs would otherwise go unnoticed.
    const unfitted = steps
      .filter(({ step }) => !runs.some(({ script, result }) => script === step.script.run && fits(step, result)))
      .map(({ playbook, step }) => `${playbook}:${step.id} (${step.script.run})`);
    expect(unfitted, "script steps with no successful harness run that fits their declared outputs").toEqual([]);
  });
});
