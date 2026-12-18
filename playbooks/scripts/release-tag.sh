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
# The helper that creates the tag is code from the checkout. Run it only when scripts/ is exactly what
# the approved merge commit holds (no edit, no staged, untracked or ignored file). Limit: a deliberately
# malicious helper that is itself part of the approved commit is not detected.
fetch_base main
git cat-file -e "$merge_commit^{commit}" 2>/dev/null || die "the approved merge commit $merge_commit is not in this checkout after fetching main; not tagging"
git diff --quiet "$merge_commit" -- scripts ||
  die "scripts/ differs from the approved merge commit $merge_commit (or has staged changes); refusing to run it. Check out that commit's scripts and start again"
git diff --cached --quiet "$merge_commit" -- scripts ||
  die "scripts/ differs from the approved merge commit $merge_commit in the index; refusing to run it"
[ -z "$(git ls-files --others -- scripts)" ] ||
  die "untracked or ignored files under scripts/ differ from the approved merge commit $merge_commit; refusing to run them"
out=$(node scripts/release.mjs tag "$version" --commit "$merge_commit" 2>&1) || die "release tag failed:
$(clip 1500 "$out")"
emit "" "$(clip 1500 "$out")"
