#!/usr/bin/env bash
# Records exactly what a ship would publish, so the human approves that and nothing else.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
tree=$(worktree_tree)
fork=$(git merge-base "origin/$base" HEAD) || die "no common history with origin/$base"
files=$(git -c core.quotePath=false diff --no-renames --name-status "$fork" "$tree")
[ -n "$files" ] || die "nothing differs from origin/$base"

secrets=$(printf '%s\n' "$files" | awk -F'\t' '$1 != "D" {print $2}' |
  grep -E '(^|/)(\.env(\.[^/]*)?|credentials\.json|settings\.local\.json|id_rsa|id_ed25519)$|\.(pem|key|p12)$' |
  grep -vE '(^|/)\.env\.(example|sample)$' || true)
[ -z "$secrets" ] || die "refusing: these files look like secrets:
$secrets"

outputs=$(jq -cn --arg tree "$tree" --arg files "$files" '{tree: $tree, files: $files}')
emit "" "snapshot $tree" "$outputs"
