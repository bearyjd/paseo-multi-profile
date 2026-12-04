#!/usr/bin/env bash
# Merges the pull request only if its head is still the approved commit and it still targets the approved base.
# Runs after a human gate. Residual window: gh pr merge cannot pin the base, so a retarget between the
# check below and the merge call merges into the other branch; that is only reported afterwards.
. "$(dirname "$0")/lib.sh"
. "$(dirname "$0")/ci-lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
base=${PLAYBOOK_INPUT_BASE:-main}
required=${PLAYBOOK_INPUT_REQUIRED_CHECKS:-check}
workflow=${PLAYBOOK_INPUT_REQUIRED_WORKFLOW:-CI}

scripts_unchanged "$base" fork
origin_repo
approved_repo=${PLAYBOOK_INPUT_APPROVED_REPO:?}
# Origin may have been repointed (for example to a fork) since the human approved: refuse then.
[ "$(printf '%s' "$REPO" | tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$approved_repo" | tr '[:upper:]' '[:lower:]')" ] ||
  die "origin is now $REPO, but $approved_repo was approved; not merging"
view() { gh pr view "$number" --repo "$REPO" --json state,baseRefName,headRefOid,mergeCommit,url,statusCheckRollup; }
pr=$(view) || die "gh pr view failed"
[ "$(jq -r .headRefOid <<<"$pr")" = "$sha" ] || die "the head moved past the approved $sha; not merging"
[ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "the pull request targets $(jq -r .baseRefName <<<"$pr") (state $(jq -r .state <<<"$pr")), not the approved $base; not merging"
if [ "$(jq -r .state <<<"$pr")" != MERGED ]; then
  # The saved CI result may be stale (a rerun of the required check can fail on the same commit): look again now.
  ci_eval "$pr" "$required" "$workflow"
  [ "$CI_STATE" = green ] || die "the required check is not green now ($CI_STATE: $CI_DETAIL); not merging"
  run_redacted gh pr merge "$number" --repo "$REPO" --merge --match-head-commit "$sha" || die "gh pr merge failed"
  pr=$(view) || die "merge sent, but gh pr view failed"
  [ "$(jq -r .state <<<"$pr")" = MERGED ] || die "the pull request is not merged yet: $(jq -r .url <<<"$pr")"
  [ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "WARNING: the pull request was retargeted between the base check and the merge. It targets $(jq -r .baseRefName <<<"$pr") now, not the approved $base, and the merge may already have happened into $(jq -r .baseRefName <<<"$pr"). GitHub cannot pin the base of a merge. Inspect it with: gh pr view $number --json state,baseRefName,mergeCommit, then revert the merge on that branch if it is unwanted: $(jq -r .url <<<"$pr")"
fi

outputs=$(jq -c '{merge_commit: (.mergeCommit.oid // "unknown")}' <<<"$pr")
emit "" "merged $(jq -r .url <<<"$pr")" "$outputs"
