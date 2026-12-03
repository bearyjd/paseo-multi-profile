#!/usr/bin/env bash
# Resolves the ref under test to one commit on origin, so the checklist, the approval and the install all name the same code.
. "$(dirname "$0")/lib.sh"

ref=${PLAYBOOK_INPUT_REF:?}
scripts_unchanged main
git fetch --quiet origin '+refs/heads/*:refs/remotes/origin/*' || die "fetch failed"
resolve_ref "$ref"
outputs=$(jq -cn --arg commit "$RESOLVED" '{commit: $commit}')
emit "" "$ref is $RESOLVED" "$outputs"
