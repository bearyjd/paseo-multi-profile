#!/usr/bin/env bash
# Merges the pull request only if its head is still the approved commit and it still targets the approved base.
# Runs after a human gate. Residual window: gh pr merge cannot pin the base, so a retarget between the
# check below and the merge call merges into the other branch; that is only reported afterwards.
. "$(dirname "$0")/lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
base=${PLAYBOOK_INPUT_BASE:-main}
view() { gh pr view "$number" --json state,baseRefName,headRefOid,mergeCommit,url; }

scripts_unchanged "$base"
pr=$(view) || die "gh pr view failed"
[ "$(jq -r .headRefOid <<<"$pr")" = "$sha" ] || die "the head moved past the approved $sha; not merging"
[ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "the pull request targets $(jq -r .baseRefName <<<"$pr") (state $(jq -r .state <<<"$pr")), not the approved $base; not merging"
if [ "$(jq -r .state <<<"$pr")" != MERGED ]; then
  run_redacted gh pr merge "$number" --merge --match-head-commit "$sha" || die "gh pr merge failed"
  pr=$(view) || die "merge sent, but gh pr view failed"
  [ "$(jq -r .state <<<"$pr")" = MERGED ] || die "the pull request is not merged yet: $(jq -r .url <<<"$pr")"
  [ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "WARNING: the pull request was retargeted between the base check and the merge. It targets $(jq -r .baseRefName <<<"$pr") now, not the approved $base, and the merge may already have happened into $(jq -r .baseRefName <<<"$pr"). GitHub cannot pin the base of a merge. Inspect it with: gh pr view $number --json state,baseRefName,mergeCommit, then revert the merge on that branch if it is unwanted: $(jq -r .url <<<"$pr")"
fi

outputs=$(jq -c '{merge_commit: (.mergeCommit.oid // "unknown")}' <<<"$pr")
emit "" "merged $(jq -r .url <<<"$pr")" "$outputs"
