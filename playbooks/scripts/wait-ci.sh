#!/usr/bin/env bash
# One look at the pull request's checks. 75 = still running; outcome green or red.
# The checks named in PLAYBOOK_INPUT_REQUIRED_CHECKS (default: check, this repo's CI job) must exist
# and succeed, as check runs of the workflow named in PLAYBOOK_INPUT_REQUIRED_WORKFLOW (default CI,
# .github/workflows/ci.yml), never as a commit status of the same name: an unrelated or skipped check never makes the pull request green.
. "$(dirname "$0")/lib.sh"

number=${PLAYBOOK_INPUT_PR_NUMBER:?}
sha=${PLAYBOOK_INPUT_HEAD_SHA:?}
base=${PLAYBOOK_INPUT_BASE:-main}
required=${PLAYBOOK_INPUT_REQUIRED_CHECKS:-check}
workflow=${PLAYBOOK_INPUT_REQUIRED_WORKFLOW:-CI}

scripts_unchanged "$base"
pr=$(gh pr view "$number" --json state,baseRefName,headRefOid,mergeable,statusCheckRollup,url) || not_yet "gh pr view failed; retrying"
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

# Check runs carry status and conclusion; commit statuses carry state.
verdict=$(jq -c --arg required "$required" --arg workflow "$workflow" '
  [.statusCheckRollup[]? | {
    name: (.name // .context),
    real: (.__typename == "CheckRun" and (.workflowName // "") == $workflow),
    result: (.conclusion // .state // ""),
    pending: (if has("status") then .status != "COMPLETED" else (.state == "PENDING" or .state == "EXPECTED") end)
  }] as $all
  | ($required | split(",") | map(select(. != ""))) as $req
  | {
      pending: ($all | map(select(.pending)) | length),
      missing: ($req - ($all | map(select(.real) | .name))),
      failed: ($all | map(select((.pending | not) and (.result as $r | ["FAILURE","ERROR","CANCELLED","TIMED_OUT","ACTION_REQUIRED","STARTUP_FAILURE","STALE"] | index($r) != null)) | .name)),
      required_not_success: ($all | map(select(.real and (.name as $n | ($req | index($n) != null) and (.pending | not) and .result != "SUCCESS")) | .name))
    }' <<<"$pr")

[ "$(jq .pending <<<"$verdict")" -eq 0 ] || not_yet "$(jq .pending <<<"$verdict") check(s) still running"
[ "$(jq '.missing | length' <<<"$verdict")" -eq 0 ] || not_yet "waiting for required check(s): $(clip 300 "$(jq -r '.missing | join(", ")' <<<"$verdict")")"
# Names are clipped (80 characters each, 300 in all): a matrix can fail dozens of jobs, and a final line over 4000 characters
# cannot be parsed by the plugin (which would then take the first outcome, green).
bad=$(jq -r '(.failed + .required_not_success) | unique as $u | ($u | length) as $n
  | ([$u[] | gsub("[[:cntrl:]]"; "?") | .[0:80]] | reduce .[] as $x ({s: "", k: 0}; if (.s | length) + ($x | length) + 2 <= 300 then {s: (if .s == "" then $x else .s + ", " + $x end), k: (.k + 1)} else . end)) as $r
  | $r.s + (if $r.k < $n then " (and \($n - $r.k) more)" else "" end)' <<<"$verdict")
if [ -n "$bad" ]; then
  if [ "$(jq '.required_not_success | length' <<<"$verdict")" -gt 0 ]; then ci_result="required check failed"; else ci_result="an optional check failed"; fi
  emit red "CI did not pass on $(clip 200 "$url"): $bad. Read the log with: gh run list --commit $sha, then gh run view <id> --log-failed" "$(jq -cn --arg r "$ci_result" '{ci_result: $r}')"
else
  emit green "CI passed on $(clip 200 "$url")" "$(jq -cn '{ci_result: "required check passed"}')"
fi
