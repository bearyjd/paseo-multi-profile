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
  git -c core.quotePath=false log --no-renames --diff-filter=AM --name-only --pretty=format: "$fork..HEAD"; } | LC_ALL=C sort -u)
merges=$(git rev-list --merges "$fork..HEAD")
[ -z "$merges" ] || die "refusing: merge commits among the commits to be pushed (the push would publish the history they merge in, which this gate does not show). Rebase the branch onto origin/$base so it is linear:
$(printf '%s\n' "$merges" | head -n 5)"
secrets=$(printf '%s\n' "$names" | secret_names)
[ -z "$secrets" ] || die "refusing: these files look like secrets (in the tree or in a commit about to be pushed):
$secrets"

# Everything the push publishes, not only the final diff: the commits, and file names that some
# commit touched but the final diff does not show (added then removed, or changed then reverted).
commits=$(git -c core.quotePath=false log --no-merges --pretty='format:%h %s' "$fork..HEAD")
final_names=$(printf '%s\n' "$files" | cut -f2- | tr '\t' '\n' | LC_ALL=C sort -u)
touched=$(git -c core.quotePath=false log --no-renames --name-only --pretty=format: "$fork..HEAD" | sed '/^$/d' | LC_ALL=C sort -u)
extra=$(LC_ALL=C comm -23 <(printf '%s\n' "$touched") <(printf '%s\n' "$final_names") | sed '/^$/d')

# The plugin keeps the last 4000 characters of output: keep the whole result line under 3500.
fmax=1400 cmax=600 emax=400
while :; do
  outputs=$(jq -cn --arg tree "$tree" --arg branch "$BRANCH" --arg head "$head" \
    --arg files "$(clip "$fmax" "$files")" \
    --arg commits "$(or_none "$(clip "$cmax" "$commits")")" \
    --arg extra "$(or_none "$(clip "$emax" "$extra")")" \
    '{tree: $tree, files: $files, commits: $commits, extra_files: $extra, approved_branch: $branch, approved_head: $head}')
  line=$(emit "" "snapshot $tree on $BRANCH at $head" "$outputs")
  [ "${#line}" -lt 3400 ] || [ "$fmax" -le 200 ] || { fmax=$((fmax / 2)); cmax=$((cmax / 2)); emax=$((emax / 2)); continue; }
  break
done
printf '%s\n' "$line"
