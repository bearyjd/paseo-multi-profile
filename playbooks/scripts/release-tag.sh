#!/usr/bin/env bash
# Tags the merged release commit and pushes the tag. Runs after the human's tag gate.
. "$(dirname "$0")/lib.sh"

version=${PLAYBOOK_INPUT_VERSION:?}
origin_repo
out=$(node scripts/release.mjs tag "$version" 2>&1) || die "release tag failed:
$(clip 1500 "$out")"
emit "" "$(clip 1500 "$out")"
