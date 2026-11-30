// Release helper. `notes` prints one version's CHANGELOG.md section; `lint` checks its structure.
import { readFileSync } from "node:fs";
import { ChangelogError, findSection, isVersion, lint } from "./lib/changelog.mjs";

const USAGE =
  "usage: release.mjs notes <vX.Y.Z> | lint | prepare <patch|minor|major|X.Y.Z> | tag <X.Y.Z> [--commit <sha>]";
const CHANGELOG = new URL("../CHANGELOG.md", import.meta.url);

/** An expected failure: printed as one `release: <reason>` line. */
class Failure extends Error {}

function readChangelog() {
  try {
    return readFileSync(CHANGELOG, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new Failure("CHANGELOG.md not found");
    throw error;
  }
}

const commands = {
  notes([tag = ""]) {
    const version = tag.slice(1);
    if (!tag.startsWith("v") || !isVersion(version)) throw new Failure(`bad tag ${tag}`);
    process.stdout.write(`${findSection(readChangelog(), version).body}\n`);
    return 0;
  },
  lint() {
    const problems = lint(readChangelog());
    for (const problem of problems) console.error(`release: CHANGELOG.md: ${problem}`);
    return problems.length > 0 ? 1 : 0;
  },
};

function main([name, ...args]) {
  if (!Object.hasOwn(commands, name ?? "")) throw new Failure(USAGE);
  return commands[name](args);
}

try {
  // exitCode rather than exit(), so piped output is flushed.
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (!(error instanceof Failure) && !(error instanceof ChangelogError)) throw error;
  console.error(`release: ${error.message}`);
  process.exitCode = 1;
}
