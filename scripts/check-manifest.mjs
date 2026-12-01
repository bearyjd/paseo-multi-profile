// Checks paseo-plugin.json in the current directory. Run from the repository root.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { checkManifest } from "./lib/manifest-check.mjs";

const root = process.cwd();

function fsInfo(path) {
  const info = { exists: false, isFile: false, isSymlink: false, realInside: false };
  let current = root;
  let stats;
  // Every component is checked, so a symlinked directory is caught too.
  for (const part of path.split("/")) {
    current = join(current, part);
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return info;
      throw error;
    }
    if (stats.isSymbolicLink()) info.isSymlink = true;
  }
  info.exists = true;
  info.isFile = stats.isFile();
  if (!info.isSymlink) {
    info.realInside = realpathSync(resolve(root, path)).startsWith(realpathSync(root) + sep);
  }
  return info;
}

const readJson = (name) => JSON.parse(readFileSync(name, "utf8"));

let problems;
try {
  problems = checkManifest(readJson("paseo-plugin.json"), readJson("package.json").files, fsInfo);
} catch (error) {
  problems = [error.message];
}
for (const problem of problems) console.log(`::error::${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
