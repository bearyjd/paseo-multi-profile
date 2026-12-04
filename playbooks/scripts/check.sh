#!/usr/bin/env bash
# npm run check (typecheck and tests), installing dependencies first when they are missing or stale.
# This runs the branch's own code (package scripts, tests) with the daemon's environment, before
# anything is approved: start Ship only on code you trust. scripts_unchanged also covers
# package.json, package-lock.json and tests/, so a changed one needs allow_script_changes=yes.
. "$(dirname "$0")/lib.sh"

scripts_unchanged "${PLAYBOOK_INPUT_BASE:-main}" strict
if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  run_redacted npm ci || die "npm ci failed"
fi
if ! log=$(npm run check 2>&1); then
  die "npm run check failed. Last lines:
$(printf '%s\n' "$log" | tail -n 40)"
fi
emit "" "npm run check passed"
