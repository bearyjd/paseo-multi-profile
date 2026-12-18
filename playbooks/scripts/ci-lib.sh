# shellcheck shell=bash
# The required-check predicate, shared by wait-ci.sh and merge-pr.sh. Sourced (after lib.sh), never run.
# Needs the helpers of lib.sh (clip).

# ci_eval PR_JSON REQUIRED_CHECKS [WORKFLOW_NAME]
# PR_JSON is gh pr view --json statusCheckRollup,... output. Sets CI_STATE to green, red or pending
# and CI_DETAIL to a short human reason.
# A required check only counts when it is a check run (not a commit status) with a required display
# name whose workflowName is WORKFLOW_NAME (default CI). No gh call is made. Known limit: the match is
# by display names, so another workflow that reuses them could satisfy it.
# EVERY entry of statusCheckRollup is counted: an entry of unknown shape (not an object, or with
# neither status nor state) is pending, never dropped, so it can never make the result green.
# shellcheck disable=SC2034  # CI_STATE and CI_DETAIL are read by the scripts that source this file
ci_eval() {
  local pr=$1 required=$2 workflow=${3:-CI} verdict bad
  verdict=$(jq -c --arg required "$required" --arg workflow "$workflow" '
    (.statusCheckRollup // []) as $roll
    | if ($roll | type) != "array" then error("statusCheckRollup is not a list") else . end
    | [$roll[] | if type != "object" then {name: "unknown entry", real: false, result: "", pending: true}
      else {
        name: ((.name // .context // "unknown entry") | tostring | if . == "" then "unnamed check" else . end),
        real: (.__typename == "CheckRun" and (.workflowName // "") == $workflow),
        result: ((.conclusion // .state // "") | tostring),
        pending: (if has("status") then .status != "COMPLETED"
                  elif has("state") then (.state == "PENDING" or .state == "EXPECTED")
                  else true end)
      } end] as $all
    | ($required | split(",") | map(select(. != ""))) as $req
    | {
        pending: ($all | map(select(.pending)) | length),
        missing: ($req - ($all | map(select(.real) | .name))),
        # A finished entry with no conclusion or state is unknown, which never counts as passed.
        # Only a known-good result passes for a finished entry; an empty or unfamiliar one is unknown, never passed.
        failed: ($all | map(select((.pending | not) and (.result as $r | ["SUCCESS","NEUTRAL","SKIPPED"] | index($r) == null)) | .name)),
        required_not_success: ($all | map(select(.real and (.name as $n | ($req | index($n) != null) and (.pending | not) and .result != "SUCCESS")) | .name))
      }' <<<"$pr") || { CI_STATE=pending; CI_DETAIL="could not evaluate the checks"; return 0; }
  if [ "$(jq .pending <<<"$verdict")" -ne 0 ]; then
    CI_STATE=pending; CI_DETAIL="$(jq .pending <<<"$verdict") check(s) still running"; return 0
  fi
  if [ "$(jq '.missing | length' <<<"$verdict")" -ne 0 ]; then
    CI_STATE=pending; CI_DETAIL="waiting for required check(s): $(clip 300 "$(jq -r '.missing | join(", ")' <<<"$verdict")")"; return 0
  fi
  # Names are cut at 80 characters, 300 in all: a matrix can fail dozens of jobs. Credentials in a URL are hidden
  # before the cut, or a name cut between the token and its @ would keep the token.
  bad=$(jq -r '(.failed + .required_not_success) | unique as $u | ($u | length) as $n
    | ([$u[] | gsub("[[:cntrl:]]"; "?") | gsub("(?<s>(https?|ssh)://)[^/@\\s]+@"; "\(.s)***@"; "i") | .[0:80]] | reduce .[] as $x ({s: "", k: 0}; if (.s | length) + ($x | length) + 2 <= 300 then {s: (if .s == "" then $x else .s + ", " + $x end), k: (.k + 1)} else . end)) as $r
    | $r.s + (if $r.k < $n then " (and \($n - $r.k) more)" else "" end)' <<<"$verdict")
  # Decided on the count of failed entries, never on the text of their names.
  if [ "$(jq '(.failed + .required_not_success) | length' <<<"$verdict")" -gt 0 ]; then
    CI_STATE=red
    if [ "$(jq '.required_not_success | length' <<<"$verdict")" -gt 0 ]; then CI_RESULT="required check failed"; else CI_RESULT="an optional check failed"; fi
    CI_DETAIL=$bad
  else
    CI_STATE=green; CI_RESULT="required check passed"; CI_DETAIL=""
  fi
}
