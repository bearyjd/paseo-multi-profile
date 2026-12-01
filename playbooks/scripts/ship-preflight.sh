#!/usr/bin/env bash
# There is a feature branch with something to ship, and gh works for the daemon.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
branch=$(feature_branch "$base") || { printf '%s\n' "$branch"; exit 1; }
gh auth status >/dev/null 2>&1 || die "gh is not authenticated for the Paseo daemon"
git fetch --quiet origin "$base" || die "could not fetch origin/$base"
[ -z "$(git diff --name-only --diff-filter=U)" ] || die "unresolved merge conflicts"
ahead=$(git rev-list --count "origin/$base..HEAD")
dirty=$(git status --porcelain)
[ "$ahead" -gt 0 ] || [ -n "$dirty" ] || die "nothing to ship: no commits ahead of origin/$base and a clean tree"

emit "" "$branch is $ahead commit(s) ahead of origin/$base"
