#!/usr/bin/env bash
# npm run check (typecheck and tests), installing dependencies first when they are missing or stale.
. "$(dirname "$0")/lib.sh"

if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  npm ci >&2 || die "npm ci failed"
fi
if ! log=$(npm run check 2>&1); then
  die "npm run check failed. Last lines:
$(printf '%s\n' "$log" | tail -n 40)"
fi
emit "" "npm run check passed"
