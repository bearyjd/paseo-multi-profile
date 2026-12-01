#!/usr/bin/env bash
# Points a -dev install of this plugin at a ref of origin and verifies the daemon runs that commit.
. "$(dirname "$0")/lib.sh"

ref=${PLAYBOOK_INPUT_REF:?}
id=${PLAYBOOK_INPUT_PLUGIN_ID:?}
[[ $id == *-dev ]] || die "refusing plugin id '$id': only an id ending in -dev may be replaced"
[[ $ref =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable ref: $ref"
remote=$(git remote get-url origin)

if [[ $ref =~ ^[0-9a-f]{40}$ ]]; then
  commit=$ref
else
  found=$(git ls-remote origin "refs/heads/$ref" "refs/tags/$ref" "refs/tags/$ref^{}") || die "ls-remote failed"
  [ -n "$found" ] || die "origin has no branch or tag '$ref' (push it first)"
  if grep -q $'\trefs/heads/' <<<"$found" && grep -q $'\trefs/tags/' <<<"$found"; then
    die "'$ref' is both a branch and a tag on origin"
  fi
  # An annotated tag lists the tag object and, with ^{}, the commit.
  commit=$(awk '/\^\{\}$/ {peeled=$1} NR==1 {first=$1} END {print peeled ? peeled : first}' <<<"$found")
fi

# Compare remotes without a trailing slash or .git.
normal() { local u=${1%/}; printf '%s' "${u%.git}"; }
entry() { paseo plugin ls --json | jq -c --arg id "$id" '[.[] | select(.id == $id)] | first // empty'; }

before=$(entry) || die "paseo plugin ls failed"
previous=""
if [ -n "$before" ]; then
  [ "$(normal "$(jq -r '.remote // ""' <<<"$before")")" = "$(normal "$remote")" ] ||
    die "plugin $id is not a Git install of $remote; not touching it"
  previous=$(jq -r '.commit // ""' <<<"$before")
  paseo plugin update "$id" --ref "$ref" --json >&2 || die "paseo plugin update failed"
else
  paseo plugin install "$remote" --id "$id" --ref "$ref" --json >&2 || die "paseo plugin install failed"
fi

after=$(entry) || die "paseo plugin ls failed after the change"
got=$(jq -r '.commit // ""' <<<"$after")
status=$(jq -r '.status // "missing"' <<<"$after")
[ "$got" = "$commit" ] && [ "$status" = running ] ||
  die "$id is at ${got:-nothing} ($status), wanted $commit running. To stop it: paseo plugin disable $id"

outputs=$(jq -cn --arg previous "$previous" --arg commit "$commit" '{previous_commit: $previous, installed_commit: $commit}')
emit "" "$id runs $commit (was ${previous:-not installed})" "$outputs"
