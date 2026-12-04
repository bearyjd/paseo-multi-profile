#!/usr/bin/env bash
# There is a feature branch with something to ship, gh works for the daemon, and the scripts are the base's.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
feature_branch "$base"
branch=$BRANCH
gh auth status >/dev/null 2>&1 || die "gh is not authenticated for the Paseo daemon"
origin_repo
scripts_unchanged "$base" strict
git fetch --quiet origin "$base" || die "could not fetch origin/$base"
[ -z "$(git diff --name-only --diff-filter=U)" ] || die "unresolved merge conflicts"
ahead=$(git rev-list --count "origin/$base..HEAD")
dirty=$(git status --porcelain)
[ "$ahead" -gt 0 ] || [ -n "$dirty" ] || die "nothing to ship: no commits ahead of origin/$base and a clean tree"

emit "" "$branch is $ahead commit(s) ahead of origin/$base"
