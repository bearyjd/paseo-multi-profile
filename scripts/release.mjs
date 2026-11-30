// Release helper. See scripts/lib/release-commands.mjs for the subcommands and exit codes in
// docs/features/release-polish/specs.md.
import { fileURLToPath } from "node:url";
import { createIo } from "./lib/node-io.mjs";
import { main } from "./lib/release-commands.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

// exitCode rather than exit(), so piped output is flushed.
process.exitCode = await main(process.argv.slice(2), createIo(root));
