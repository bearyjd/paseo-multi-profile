#!/usr/bin/env bash
# Points a -dev install of this plugin at a ref of origin and verifies the daemon runs that commit.
# With PLAYBOOK_INPUT_EXPECT_COMMIT it first checks the plugin still runs that commit, so a restore
# never overwrites an install someone else changed.
. "$(dirname "$0")/lib.sh"

ref=${PLAYBOOK_INPUT_REF:?}
id=${PLAYBOOK_INPUT_PLUGIN_ID:?}
expect=${PLAYBOOK_INPUT_EXPECT_COMMIT:-}
[[ $id == *-dev ]] || die "refusing plugin id '$id': only an id ending in -dev may be replaced"
scripts_unchanged main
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
  if [ -n "$expect" ] && [ "$previous" != "$expect" ]; then
    die "$id runs ${previous:-nothing}, not the $expect this run installed: someone changed it. Not touching it."
  fi
  paseo plugin update "$id" --ref "$ref" --json >&2 || die "paseo plugin update failed"
else
  [ -z "$expect" ] || die "$id is not installed, but this run expected it at $expect"
  paseo plugin install "$remote" --id "$id" --ref "$ref" --json >&2 || die "paseo plugin install failed"
fi

after=$(entry) || die "paseo plugin ls failed after the change"
got=$(jq -r '.commit // ""' <<<"$after")
status=$(jq -r '.status // "missing"' <<<"$after")
[ "$got" = "$commit" ] && [ "$status" = running ] ||
  die "$id is at ${got:-nothing} ($status), wanted $commit running. To stop it: paseo plugin disable $id"

outputs=$(jq -cn --arg previous "$(or_none "$previous")" --arg commit "$commit" '{previous_commit: $previous, installed_commit: $commit}')
emit "" "$id runs $commit (was $(or_none "$previous"))" "$outputs"
