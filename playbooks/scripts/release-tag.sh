#!/usr/bin/env bash
# Tags the merged release commit and pushes the tag. Runs after the human's tag gate.
. "$(dirname "$0")/lib.sh"

version=${PLAYBOOK_INPUT_VERSION:?}
approved_repo=${PLAYBOOK_INPUT_APPROVED_REPO:?}
merge_commit=${PLAYBOOK_INPUT_MERGE_COMMIT:?}
origin_repo
# Tag what the human approved: the repository recorded at the approval, and the commit the merge step
# reported (shown at the tag gate), never whatever origin or a lookup of the pull request says now.
[ "$(_lower "$REPO")" = "$(_lower "$approved_repo")" ] ||
  die "origin is now $REPO, but $approved_repo was approved; not tagging"
[[ $merge_commit =~ ^[0-9a-f]{40}$ ]] || die "the merge step reported no commit id; not tagging"
out=$(node scripts/release.mjs tag "$version" --commit "$merge_commit" 2>&1) || die "release tag failed:
$(clip 1500 "$out")"
emit "" "$(clip 1500 "$out")"
