// Runs tests/playbook-scripts/harness.sh: every playbook script against a throwaway repository
// with fake gh and paseo commands.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("..", import.meta.url));
const have = (cmd) => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;

describe.skipIf(!have("jq") || !have("git"))("playbook scripts", () => {
  it("pass every check of the harness", { timeout: 240_000 }, () => {
    const run = spawnSync("bash", ["tests/playbook-scripts/harness.sh", root], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const lines = run.stdout.split("\n");
    const failed = lines.filter((line) => line.startsWith("FAIL"));
    expect(failed, run.stdout + run.stderr).toEqual([]);
    expect(lines.some((line) => /^passed \d+ failed 0$/.test(line)), run.stdout + run.stderr).toBe(true);
    expect(run.status).toBe(0);
  });
});
