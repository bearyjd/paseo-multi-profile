#!/usr/bin/env bash
# Merges the pull request only if its head is still the approved commit. Runs after a human gate.
. "$(dirname "$0")/lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
view() { gh pr view "$number" --json state,headRefOid,mergeCommit,url; }

pr=$(view) || die "gh pr view failed"
[ "$(jq -r .headRefOid <<<"$pr")" = "$sha" ] || die "the head moved past the approved $sha; not merging"
if [ "$(jq -r .state <<<"$pr")" != MERGED ]; then
  gh pr merge "$number" --merge --match-head-commit "$sha" >&2 || die "gh pr merge failed"
  pr=$(view) || die "merge sent, but gh pr view failed"
  [ "$(jq -r .state <<<"$pr")" = MERGED ] || die "the pull request is not merged yet: $(jq -r .url <<<"$pr")"
fi

outputs=$(jq -c '{merge_commit: .mergeCommit.oid}' <<<"$pr")
emit "" "merged $(jq -r .url <<<"$pr")" "$outputs"
