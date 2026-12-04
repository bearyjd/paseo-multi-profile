#!/usr/bin/env bash
# One look at the pull request's checks. 75 = still running; outcome green or red.
# The checks named in PLAYBOOK_INPUT_REQUIRED_CHECKS (default: check, this repo's CI job) must exist
# and succeed, as check runs of the workflow run whose path is PLAYBOOK_INPUT_REQUIRED_WORKFLOW_PATH
# (default .github/workflows/ci.yml), never as a commit status of the same name or a same-named job of
# another workflow (see ci-lib.sh): an unrelated or skipped check never makes the pull request green.
. "$(dirname "$0")/lib.sh"
. "$(dirname "$0")/ci-lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
base=${PLAYBOOK_INPUT_BASE:-main}
required=${PLAYBOOK_INPUT_REQUIRED_CHECKS:-check}
wpath=${PLAYBOOK_INPUT_REQUIRED_WORKFLOW_PATH:-.github/workflows/ci.yml}

scripts_unchanged "$base" fork
origin_repo
pr=$(gh pr view "$number" --repo "$REPO" --json state,baseRefName,headRefOid,mergeable,statusCheckRollup,url) || not_yet "gh pr view failed; retrying"
state=$(jq -r .state <<<"$pr")
head=$(jq -r .headRefOid <<<"$pr")
url=$(jq -r .url <<<"$pr")

[ "$(jq -r .baseRefName <<<"$pr")" = "$base" ] || die "the pull request now targets $(jq -r .baseRefName <<<"$pr"), not $base: $url"
if [ "$head" != "$sha" ]; then
  git merge-base --is-ancestor "$head" "$sha" 2>/dev/null && not_yet "GitHub still shows the older head $head"
  die "the pull request head is $head, not the approved $sha: $url"
fi
[ "$state" != CLOSED ] || die "the pull request was closed: $url"
[ "$state" != MERGED ] || { emit green "already merged: $url" "$(jq -cn '{ci_result: "pull request already merged, checks not examined"}')"; exit 0; }
[ "$(jq -r .mergeable <<<"$pr")" != CONFLICTING ] || die "the pull request conflicts with its base: $url"

ci_eval "$pr" "$required" "$wpath"
case "$CI_STATE" in
  pending) not_yet "$CI_DETAIL" ;;
  red) emit red "CI did not pass on $(clip 200 "$url"): $CI_DETAIL. Read the log with: gh run list --repo $REPO --commit $sha, then gh run view <id> --log-failed" "$(jq -cn --arg r "$CI_RESULT" '{ci_result: $r}')" ;;
  *) emit green "CI passed on $(clip 200 "$url")" "$(jq -cn --arg r "$CI_RESULT" '{ci_result: $r}')" ;;
esac
