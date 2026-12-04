#!/usr/bin/env bash
# Points a -dev install of this plugin at a ref of origin and verifies the daemon runs that commit.
# With PLAYBOOK_INPUT_EXPECT_COMMIT it first checks the plugin still runs that commit, so a restore
# does not overwrite an install someone else changed. If the plugin already runs the target commit
# (a restart repeated a step that had worked) it succeeds without touching the plugin.
#
# Known limit: the commit check and `paseo plugin update` are two separate calls, so an install
# changed by someone else between them can still be overwritten. The check is repeated right before
# the update to keep that window as short as it can be. Closing it needs paseo to offer a
# compare-and-swap update (update only if the plugin is still at commit X).
. "$(dirname "$0")/lib.sh"

ref=${PLAYBOOK_INPUT_REF:?}
id=${PLAYBOOK_INPUT_PLUGIN_ID:?}
expect=${PLAYBOOK_INPUT_EXPECT_COMMIT:-}
[[ $id == *-dev ]] || die "refusing plugin id '$id': only an id ending in -dev may be replaced"
if [ -n "$expect" ]; then
  # A restore refused by the guard leaves the plugin as it is: read what it reports (read-only) and say so.
  if ! guard=$(scripts_unchanged main fork 2>&1 >/dev/null); then
    # Only this plugin's entry, from the id-filtered JSON lookup; clip hides credentials BEFORE it cuts.
    if listing=$(paseo plugin ls --json 2>/dev/null) && now=$(jq -c --arg id "$id" '[.[] | select(.id == $id)] | first // empty' <<<"$listing" 2>/dev/null); then
      now=$(clip 600 "${now:-$id is not in the plugin list}")
    else
      now="the lookup failed (paseo plugin ls --json did not answer), so the state of $id is unknown"
    fi
    die "$guard
The restore was refused, so $id was not changed. It MAY still run the test commit $expect (or something else: another install may have changed it since).
paseo plugin ls reports:
$now
The refusal is safe. If you want to restore by hand, first check with paseo plugin ls that $id still runs $expect, then review the differences and run: paseo plugin update $id --ref $ref"
  fi
else
  scripts_unchanged main fork
fi
remote=$(git remote get-url origin)
# The requested ref lets a tag-only commit (a tag on origin no branch holds) through, as resolve-ref.sh did.
resolve_ref "$ref" "${PLAYBOOK_INPUT_REQUESTED_REF:-}"
commit=$RESOLVED

# Compare remotes without a trailing slash or .git.
normal() { local u=${1%/}; printf '%s' "${u%.git}"; }
entry() { paseo plugin ls --json | jq -c --arg id "$id" '[.[] | select(.id == $id)] | first // empty'; }

before=$(entry) || die "paseo plugin ls failed"
previous=""
if [ -n "$before" ]; then
  [ "$(normal "$(jq -r '.remote // ""' <<<"$before")")" = "$(normal "$remote")" ] ||
    die "plugin $id is not a Git install of this repository's origin; not touching it"
  previous=$(jq -r '.commit // ""' <<<"$before")
  if [ "$previous" = "$commit" ] && [ "$(jq -r '.status // "missing"' <<<"$before")" = running ]; then
    # Already there: this step ran before and its result was lost. The earlier commit is not known.
    emit "" "$id already runs $commit" "$(jq -cn --arg commit "$commit" '{previous_commit: "unknown (already at target)", installed_commit: $commit}')"
    exit 0
  fi
  if [ -n "$expect" ] && [ "$previous" != "$expect" ]; then
    die "$id runs ${previous:-nothing}, not the $expect this run installed: someone changed it. Not touching it."
  fi
  # Read it again right before the update: this is the narrowest window without paseo support.
  if [ -n "$expect" ]; then
    now=$(entry) || die "paseo plugin ls failed"
    [ "$(jq -r '.commit // ""' <<<"$now")" = "$expect" ] || die "$id changed while this step ran: someone changed it. Not touching it."
  fi
  run_redacted paseo plugin update "$id" --ref "$commit" --json || die "paseo plugin update failed"
else
  [ -z "$expect" ] || die "$id is not installed, but this run expected it at $expect"
  run_redacted paseo plugin install "$remote" --id "$id" --ref "$commit" --json || die "paseo plugin install failed"
fi

after=$(entry) || die "paseo plugin ls failed after the change"
got=$(jq -r '.commit // ""' <<<"$after")
status=$(jq -r '.status // "missing"' <<<"$after")
[ "$got" = "$commit" ] && [ "$status" = running ] ||
  die "$id is at ${got:-nothing} ($status), wanted $commit running. To stop it: paseo plugin disable $id"

outputs=$(jq -cn --arg previous "$(or_none "$previous")" --arg commit "$commit" '{previous_commit: $previous, installed_commit: $commit}')
emit "" "$id runs $commit (was $(or_none "$previous"))" "$outputs"
