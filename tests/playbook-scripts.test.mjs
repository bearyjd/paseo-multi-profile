// Runs tests/playbook-scripts/harness.sh: every playbook script against a throwaway repository
// with fake gh and paseo commands, then checks what the scripts emitted against the playbooks' YAML.
//
// Without jq or git this suite FAILS, because skipping it would let `npm run check` pass without
// exercising the scripts. Set SKIP_PLAYBOOK_SCRIPTS=1 to skip it on purpose (never in CI).
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { cleanEnv } from "./playbook-scripts/env.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const have = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
const skip = process.env.SKIP_PLAYBOOK_SCRIPTS === "1";
// The scripts run in an environment built from an ALLOWLIST (tests/playbook-scripts/env.mjs): PLAYBOOK_*,
// GH_*, GITHUB_* and above all GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE (set by a hook or a wrapper) are
// dropped, because the harness resets, cleans and deletes branches. A shipped playbook change sets
// PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES in the process that runs `npm run check`.
// A little under the vitest timeout of the harness test, so a hung child is a clear failure of its own.
const harnessTimeout = 290_000;
const scratch = mkdtempSync(join(tmpdir(), "playbook-scripts-"));
// The seed: the repository's tracked and untracked, not ignored, files that exist now.
const git = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8", env: cleanEnv(process.env) });
const makeSeed = (name) => {
  const seed = join(scratch, name);
  mkdirSync(seed);
  const listed = git(["ls-files", "-co", "--exclude-standard", "-z"], root);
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

  // What a hostile or careless caller environment looks like: a hook sets GIT_DIR and friends, a shipped
  // change allows script changes. The sentinel repository stands for the caller's own repository.
  const sentinel = join(scratch, "sentinel");
  const sentinelState = () => ({
    head: git(["rev-parse", "HEAD"], sentinel).stdout,
    branches: git(["branch", "--list"], sentinel).stdout,
    status: git(["status", "--porcelain", "-uall"], sentinel).stdout,
    file: readFileSync(join(sentinel, "keep.txt"), "utf8"),
  });
  const polluted = () => ({
    ...process.env,
    GIT_DIR: join(sentinel, ".git"), GIT_WORK_TREE: sentinel, GIT_INDEX_FILE: join(sentinel, ".git", "index"),
    PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES: "yes", PLAYBOOK_INPUT_BASE: "other", GH_TOKEN: "x", GITHUB_TOKEN: "x", GH_REPO: "other/x",
  });
  let before;
  // The sentinel's own commit must not depend on the caller's git configuration: a global commit.gpgSign=true without a
  // key (or a hook, an include, a template) would fail it before the harness starts. No global or system config, and the
  // identity and signing given on the command line.
  const hermetic = (env) => ({ ...cleanEnv(env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" });
  const makeSentinel = (dir, env) => {
    mkdirSync(dir);
    const run = (args) => spawnSync("git", ["-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: dir, encoding: "utf8", env: hermetic(env) });
    const steps = [["init", "-q", "-b", "main"]];
    writeFileSync(join(dir, "keep.txt"), "keep\n");
    steps.push(["add", "-A"], ["commit", "-qm", "sentinel"]);
    return steps.map((args) => ({ args, result: run(args) }));
  };
  it("have a sentinel repository for the caller-environment tests", () => {
    for (const { args, result } of makeSentinel(sentinel, process.env)) expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
    writeFileSync(join(sentinel, "untracked.txt"), "must survive git clean\n");
    writeFileSync(join(sentinel, "keep.txt"), "keep, edited\n");
    before = sentinelState();
    expect(before.status).toContain("untracked.txt");
  });
  it("make the sentinel commit although the caller's HOME has commit.gpgSign=true and gpg.program=false", () => {
    const home = join(scratch, "hostile-home");
    mkdirSync(home);
    writeFileSync(join(home, ".gitconfig"), "[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = false\n[user]\n\tname = nobody\n");
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
    // The case is real: a plain commit with that HOME fails.
    const probe = join(scratch, "hostile-probe");
    mkdirSync(probe);
    spawnSync("git", ["init", "-q"], { cwd: probe, env: cleanEnv(env) });
    writeFileSync(join(probe, "f"), "x");
    spawnSync("git", ["add", "-A"], { cwd: probe, env: cleanEnv(env) });
    const plain = spawnSync("git", ["-c", "user.email=t@example.invalid", "commit", "-qm", "x"], { cwd: probe, encoding: "utf8", env: cleanEnv(env) });
    expect(plain.status, "a plain commit with that HOME must fail, or this test proves nothing").not.toBe(0);
    for (const { args, result } of makeSentinel(join(scratch, "sentinel-hostile"), env)) expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  });

  // Unit tests of the environment building: no harness run.
  describe("the harness environment", () => {
    it("keeps what git, jq and node need and drops everything else", () => {
      const env = cleanEnv({
        PATH: "/bin", HOME: "/h", TMPDIR: "/t", LANG: "C", LC_ALL: "C", LC_CTYPE: "C", LD_LIBRARY_PATH: "/opt/lib", DYLD_LIBRARY_PATH: "/opt/dylib",
        GIT_DIR: "/x/.git", GIT_WORK_TREE: "/x", GIT_INDEX_FILE: "/x/.git/index", GIT_OBJECT_DIRECTORY: "/o", GIT_CEILING_DIRECTORIES: "/c",
        PLAYBOOK_INPUT_BASE: "other", GH_TOKEN: "t", GH_REPO: "a/b", GITHUB_TOKEN: "t", NPM_TOKEN: "t", AWS_SECRET_ACCESS_KEY: "k",
      }, { HARNESS_RESULTS: "/r" });
      expect(env).toEqual({ PATH: "/bin", HOME: "/h", TMPDIR: "/t", LANG: "C", LC_ALL: "C", LC_CTYPE: "C", LD_LIBRARY_PATH: "/opt/lib", DYLD_LIBRARY_PATH: "/opt/dylib", HARNESS_RESULTS: "/r" });
    });
    it("lets the extras win and never passes a GIT_ variable through the base", () => {
      expect(cleanEnv({ GIT_DIR: "/x", PATH: "/p" }, { PATH: "/q" })).toEqual({ PATH: "/q" });
    });
  });

  it("do not touch the caller's repository when GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE point at it (the harness unsets them itself)", { timeout: 60_000 }, () => {
    const seed = makeSeed("seed-setup");
    // Not cleanEnv: the harness must cope with the variables on its own. It stops right after its setup.
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root, seed], {
      cwd: root, encoding: "utf8", env: { ...polluted(), HARNESS_SETUP_ONLY: "1" }, timeout: 60_000, killSignal: "SIGKILL",
    });
    expect(run.status, (run.stdout ?? "") + (run.stderr ?? "")).toBe(0);
    expect(run.stdout).toContain("setup ok");
    expect(sentinelState()).toEqual(before);
  });

  it("aborts instead of resetting when the clone is not its own repository", { timeout: 60_000 }, () => {
    const seed = makeSeed("seed-abort");
    // A git that reports another top level: the harness must stop before it resets or cleans anything.
    const bin = join(scratch, "badgit");
    mkdirSync(bin);
    const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(join(bin, "git"), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = --show-toplevel ]; then echo /somewhere/else; exit 0; fi; done\nexec ${realGit} "$@"\n`, { mode: 0o755 });
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root, seed], {
      cwd: root, encoding: "utf8", env: cleanEnv({ ...process.env, PATH: `${bin}:${process.env.PATH}` }), timeout: 60_000, killSignal: "SIGKILL",
    });
    expect(run.status).toBe(2);
    expect((run.stderr ?? "") + (run.stdout ?? "")).toContain("aborting before any reset");
    expect(run.stdout).not.toMatch(/^ok /m);
  });

  // ONE full harness run: the environment is the allowlist applied to a polluted caller environment, so
  // this also covers a shipped change that allows script changes (see above).
  it("pass every check of the harness", { timeout: 300_000 }, () => {
    const seed = makeSeed("seed");
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root, seed], {
      cwd: root,
      encoding: "utf8",
      env: cleanEnv(polluted(), { HARNESS_RESULTS: results }),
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
    expect(sentinelState(), "the harness changed the caller's repository").toEqual(before);
  });

  // Portability: macOS has BSD sed and awk, and no cp --parents.
  // A sed command line with an in-place option anywhere among its options (sed -E -i, sed -n -i, sed -e X -i, sed --in-place),
  // a 0,/pattern/ address, or cp --parents. The option must stand alone as a word: s/ -i/x/ is not one.
  const gnuOnly = (line) =>
    /\bsed\b[^|;&\n]*\s(-[A-Za-z]*i[A-Za-z]*|--in-place)(?=[\s'".]|$)/.test(line) ||
    /(?<![\w.])0,\//.test(line) ||
    /\bcp\s+(-[A-Za-z]+\s+)*--parents\b/.test(line);
  it("recognise the GNU-only forms in any option order, and only those (the guard can fail)", () => {
    for (const line of [
      "sed -i s/a/b/ f", "sed -i.bak s/a/b/ f", "sed -ri s/a/b/ f", "sed --in-place s/a/b/ f", "sed -E -i '' s/a/b/ f", "sed -n -i p f",
      "sed -e s/a/b/ -i f", "sed -E -e 's/a/b/' --in-place f", "x && sed -n 's/a/b/p' -i f", "sed 0,/x/d f", "sed '0,/x/ s/a/b/' f", "cp --parents a b", "cp -r --parents a b",
    ]) expect(gnuOnly(line), line).toBe(true);
    for (const line of [
      "sed -n 's/a/b/p' f", "sed -e 's/ -i/ x/' f", "sed 's/-i/x/' f", "printf x | sed -E 's/a/b/'", "sed -n '1,/x/p' f", "git commit -i", "cp -r a b", "grep -i x f | sed s/a/b/",
    ]) expect(gnuOnly(line), line).toBe(false);
  });
  it("use no GNU-only sed -i, 0,/pattern/ address or cp --parents (the harness and the scripts)", () => {
    const files = [join(root, "tests/playbook-scripts/harness.sh")];
    const scripts = join(root, "playbooks/scripts");
    for (const name of readdirSync(scripts).filter((n) => n.endsWith(".sh"))) files.push(join(scripts, name));
    const bad = [];
    for (const file of files) {
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (/^\s*#/.test(line)) return;
        if (gnuOnly(line)) bad.push(`${file.slice(root.length)}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
    expect(bad).toEqual([]);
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
      // Bytes, which are never fewer than the UTF-16 units the plugin counts (it keeps the last 4000).
      if (Buffer.byteLength(line) >= 3500) problems.push(`${script}: result line is ${Buffer.byteLength(line)} bytes`);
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
