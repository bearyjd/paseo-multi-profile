#!/usr/bin/env bash
# Merges the pull request only if its head is still the approved commit and it still targets the approved base.
# Runs after a human gate.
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
  [ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "merged into $(jq -r .baseRefName <<<"$pr"), not the approved $base (retargeted during the merge): $(jq -r .url <<<"$pr")"
fi

outputs=$(jq -c '{merge_commit: (.mergeCommit.oid // "unknown")}' <<<"$pr")
emit "" "merged $(jq -r .url <<<"$pr")" "$outputs"
