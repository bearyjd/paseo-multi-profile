#!/usr/bin/env bash
# Resolves the ref under test to one commit on origin, so the checklist, the approval and the install all name the same code.
. "$(dirname "$0")/lib.sh"

ref=${PLAYBOOK_INPUT_REF:?}
scripts_unchanged main strict
# Ask origin first, then fetch: the commit is verified to exist here (fetched by id if the branch
# moved or was force-pushed in between), so the checklist can be told it was fetched.
resolve_ref "$ref"
git fetch --quiet --no-tags origin '+refs/heads/*:refs/remotes/origin/*' || die "fetch failed"
git cat-file -e "$RESOLVED^{commit}" || die "commit $RESOLVED is not available after the fetch"
outputs=$(jq -cn --arg commit "$RESOLVED" '{commit: $commit}')
emit "" "$ref is $RESOLVED" "$outputs"
