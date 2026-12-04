// survives.mjs KEY...: reads a script's stdout on stdin and checks that what the Paseo playbooks
// plugin keeps of it (the last 4000 UTF-16 units, JavaScript string length) still ends in a JSON
// line whose outputs are exactly KEY..., each a non-empty string.
import { readFileSync } from "node:fs";

const kept = readFileSync(0, "utf8").slice(-4000);
const lines = kept.split("\n").filter((line) => line.trim() !== "");
const keys = process.argv.slice(2).sort();
let result;
try { result = JSON.parse(lines.at(-1) ?? ""); } catch { process.exit(1); }
const outputs = result?.outputs;
if (!outputs || typeof outputs !== "object") process.exit(1);
if (JSON.stringify(Object.keys(outputs).sort()) !== JSON.stringify(keys)) process.exit(1);
process.exit(Object.values(outputs).every((v) => typeof v === "string" && v.length > 0) ? 0 : 1);
