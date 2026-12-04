# shellcheck shell=bash
# The required-check predicate, shared by wait-ci.sh and merge-pr.sh. Sourced (after lib.sh), never run.
# Needs REPO (from origin_repo) and the helpers of lib.sh.

# ci_eval PR_JSON REQUIRED_CHECKS WORKFLOW_PATH
# PR_JSON is gh pr view --json statusCheckRollup,... output. Sets CI_STATE to green, red or pending
# and CI_DETAIL to a short human reason.
# A required check only counts when it is a check run (not a commit status) whose workflow run, read
# from the run id in its detailsUrl, has the path WORKFLOW_PATH (for example .github/workflows/ci.yml)
# and the pull request head commit: another workflow that merely reuses the display names does not count.
# A lookup that fails is "pending" (try again), never green.
# shellcheck disable=SC2034  # CI_STATE and CI_DETAIL are read by the scripts that source this file
ci_eval() {
  local pr=$1 required=$2 wpath=$3 head ids id info path run_head ok="[]" verdict bad
  head=$(jq -r '.headRefOid // ""' <<<"$pr")
  # Run ids of the check runs that carry a required name.
  ids=$(jq -r --arg required "$required" '
    ($required | split(",") | map(select(. != ""))) as $req
    | [.statusCheckRollup[]? | select(.__typename == "CheckRun" and ((.name // "") as $n | $req | index($n) != null))
       | (.detailsUrl // "") | capture("/actions/runs/(?<id>[0-9]+)")? | .id] | unique | .[]' <<<"$pr") || { CI_STATE=pending; CI_DETAIL="could not read the checks"; return 0; }
  for id in $ids; do
    if ! info=$(gh api "repos/$REPO/actions/runs/$id" --jq '[.path, .head_sha] | @tsv' 2>/dev/null); then
      CI_STATE=pending; CI_DETAIL="could not look up workflow run $id"; return 0
    fi
    path=${info%%$'\t'*}; run_head=${info#*$'\t'}
    # A run of a workflow from another ref reads path@ref.
    path=${path%%@*}
    if [ "$path" = "$wpath" ] && [ "$run_head" = "$head" ]; then
      ok=$(jq -c --arg id "$id" '. + [$id]' <<<"$ok")
    fi
  done
  verdict=$(jq -c --arg required "$required" --argjson ok "$ok" '
    [.statusCheckRollup[]? | {
      name: (.name // .context),
      real: (.__typename == "CheckRun" and (((.detailsUrl // "") | capture("/actions/runs/(?<id>[0-9]+)")? | .id) as $i | $i != null and ($ok | index($i) != null))),
      result: (.conclusion // .state // ""),
      pending: (if has("status") then .status != "COMPLETED" else (.state == "PENDING" or .state == "EXPECTED") end)
    }] as $all
    | ($required | split(",") | map(select(. != ""))) as $req
    | {
        pending: ($all | map(select(.pending)) | length),
        missing: ($req - ($all | map(select(.real) | .name))),
        failed: ($all | map(select((.pending | not) and (.result as $r | ["FAILURE","ERROR","CANCELLED","TIMED_OUT","ACTION_REQUIRED","STARTUP_FAILURE","STALE"] | index($r) != null)) | .name)),
        required_not_success: ($all | map(select(.real and (.name as $n | ($req | index($n) != null) and (.pending | not) and .result != "SUCCESS")) | .name))
      }' <<<"$pr") || { CI_STATE=pending; CI_DETAIL="could not evaluate the checks"; return 0; }
  if [ "$(jq .pending <<<"$verdict")" -ne 0 ]; then
    CI_STATE=pending; CI_DETAIL="$(jq .pending <<<"$verdict") check(s) still running"; return 0
  fi
  if [ "$(jq '.missing | length' <<<"$verdict")" -ne 0 ]; then
    CI_STATE=pending; CI_DETAIL="waiting for required check(s) of $wpath: $(clip 300 "$(jq -r '.missing | join(", ")' <<<"$verdict")")"; return 0
  fi
  # Names are cut at 80 characters, 300 in all: a matrix can fail dozens of jobs.
  bad=$(jq -r '(.failed + .required_not_success) | unique as $u | ($u | length) as $n
    | ([$u[] | gsub("[[:cntrl:]]"; "?") | .[0:80]] | reduce .[] as $x ({s: "", k: 0}; if (.s | length) + ($x | length) + 2 <= 300 then {s: (if .s == "" then $x else .s + ", " + $x end), k: (.k + 1)} else . end)) as $r
    | $r.s + (if $r.k < $n then " (and \($n - $r.k) more)" else "" end)' <<<"$verdict")
  if [ -n "$bad" ]; then
    CI_STATE=red
    if [ "$(jq '.required_not_success | length' <<<"$verdict")" -gt 0 ]; then CI_RESULT="required check failed"; else CI_RESULT="an optional check failed"; fi
    CI_DETAIL=$bad
  else
    CI_STATE=green; CI_RESULT="required check passed"; CI_DETAIL=""
  fi
}
