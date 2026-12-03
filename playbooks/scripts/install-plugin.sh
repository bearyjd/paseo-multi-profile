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
  # A restore refused by the guard leaves the plugin on the test commit: say how to restore by hand.
  if ! guard=$(scripts_unchanged main 2>&1 >/dev/null); then
    die "$guard
The restore was refused, so $id is still on the test commit $expect. The refusal is safe. To restore by hand once you have reviewed the differences: paseo plugin update $id --ref $ref"
  fi
else
  scripts_unchanged main
fi
remote=$(git remote get-url origin)
resolve_ref "$ref"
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
