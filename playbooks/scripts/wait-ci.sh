#!/usr/bin/env bash
# One look at the pull request's checks. 75 = still running; outcome green or red.
. "$(dirname "$0")/lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
pr=$(gh pr view "$number" --json state,headRefOid,mergeable,statusCheckRollup,url) || not_yet "gh pr view failed; retrying"
state=$(jq -r .state <<<"$pr")
head=$(jq -r .headRefOid <<<"$pr")
url=$(jq -r .url <<<"$pr")

if [ "$head" != "$sha" ]; then
  git merge-base --is-ancestor "$head" "$sha" 2>/dev/null && not_yet "GitHub still shows the older head $head"
  die "the pull request head is $head, not the approved $sha: $url"
fi
[ "$state" != CLOSED ] || die "the pull request was closed: $url"
[ "$state" != MERGED ] || { emit green "already merged: $url"; exit 0; }
[ "$(jq -r .mergeable <<<"$pr")" != CONFLICTING ] || die "the pull request conflicts with its base: $url"

# Check runs carry status and conclusion; commit statuses carry state.
counts=$(jq -c '[.statusCheckRollup[]? | {
    name: (.name // .context),
    pending: (if has("status") then .status != "COMPLETED" else (.state == "PENDING" or .state == "EXPECTED") end),
    failed: ((.conclusion // .state) as $r |
      ["FAILURE","ERROR","CANCELLED","TIMED_OUT","ACTION_REQUIRED","STARTUP_FAILURE","STALE"] | index($r) != null)
  }] | {total: length, pending: map(select(.pending)) | length, failed: [.[] | select(.failed) | .name]}' <<<"$pr")

[ "$(jq .total <<<"$counts")" -gt 0 ] || not_yet "no checks reported yet"
[ "$(jq .pending <<<"$counts")" -eq 0 ] || not_yet "$(jq .pending <<<"$counts") check(s) still running"
if [ "$(jq '.failed | length' <<<"$counts")" -gt 0 ]; then
  emit red "CI failed on $url: $(jq -r '.failed | join(", ")' <<<"$counts"). Read the log with: gh run list --commit $sha, then gh run view <id> --log-failed"
else
  emit green "CI passed on $url"
fi
