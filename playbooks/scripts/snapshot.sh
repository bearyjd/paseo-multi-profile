#!/usr/bin/env bash
# Records exactly what a ship would publish (branch, head and tree), so the human approves that and nothing else.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
scripts_unchanged "$base"
feature_branch "$base"
head=$(git rev-parse HEAD)
tree=$(worktree_tree)
fork=$(git merge-base "origin/$base" HEAD) || die "no common history with origin/$base"
files=$(git -c core.quotePath=false diff --no-renames --name-status "$fork" "$tree")
[ -n "$files" ] || die "nothing differs from origin/$base"

# The push publishes every commit since the fork, not only the final tree: check them all.
names=$({ printf '%s\n' "$files" | awk -F'\t' '$1 != "D" {print $2}'
  git -c core.quotePath=false log --no-renames --diff-filter=AM --name-only --pretty=format: "$fork..HEAD"; } | sort -u)
secrets=$(printf '%s\n' "$names" | secret_names)
[ -z "$secrets" ] || die "refusing: these files look like secrets (in the tree or in a commit about to be pushed):
$secrets"

outputs=$(jq -cn --arg tree "$tree" --arg files "$files" --arg branch "$BRANCH" --arg head "$head" \
  '{tree: $tree, files: $files, approved_branch: $branch, approved_head: $head}')
emit "" "snapshot $tree on $BRANCH at $head" "$outputs"
