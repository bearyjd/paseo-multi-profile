#!/usr/bin/env bash
# Records exactly what a ship would publish (branch, head and tree), so the human approves that and nothing else.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
scripts_unchanged "$base" strict
fetch_base "$base"
origin_repo
feature_branch "$base"
head=$(git rev-parse HEAD)
tree=$(worktree_tree)
fork=$(git merge-base "refs/remotes/origin/$base" HEAD) || die "no common history with origin/$base"
# Names are read NUL separated (-z): git quotes tabs, newlines and double quotes in line output,
# which would hide a secret file name from the end-anchored pattern.
diff_z=$(mktemp) && log_z=$(mktemp) && trap 'rm -f "$diff_z" "$log_z"' EXIT
git diff --no-renames --name-status -z "$fork" "$tree" >"$diff_z" || die "git diff failed"
git log --no-renames --diff-filter=AMTCR --name-only -z --pretty=format: "$fork..HEAD" >"$log_z" || die "git log failed"
[ -s "$diff_z" ] || die "nothing differs from origin/$base"

# Safe for display: control characters other than the line break replaced.
display() { LC_ALL=C tr '\000-\011\013-\037\177' '?'; }
bad_name() { die "refusing: a path contains a tab or a newline, which this gate cannot show safely (rename it): $(printf '%s' "$1" | tr '\t\n' '??' | display)"; }

files="" names="" final_names="" status=""
while IFS= read -r -d '' field; do
  if [ -z "$status" ]; then status=$field; continue; fi
  case "$field" in *$'\t'* | *$'\n'*) bad_name "$field" ;; esac
  shown=$(printf '%s' "$field" | display)
  files+="$status"$'\t'"$shown"$'\n'
  final_names+="$field"$'\n'
  [ "$status" = D ] || names+="$field"$'\n'
  status=""
done <"$diff_z"
files=${files%$'\n'}
touched=""
while IFS= read -r -d '' field; do
  [ -n "$field" ] || continue
  case "$field" in *$'\t'* | *$'\n'*) bad_name "$field" ;; esac
  touched+="$field"$'\n'
done <"$log_z"
names=$(printf '%s%s' "$names" "$touched" | LC_ALL=C sort -u)

# The push publishes every commit since the fork, not only the final tree: check them all.
merges=$(git rev-list --merges "$fork..HEAD")
[ -z "$merges" ] || die "refusing: merge commits among the commits to be pushed (the push would publish the history they merge in, which this gate does not show). Rebase the branch onto origin/$base so it is linear:
$(printf '%s\n' "$merges" | head -n 5)"
secrets=$(printf '%s\n' "$names" | secret_names | display)
[ -z "$secrets" ] || die "refusing: these files look like secrets (in the tree or in a commit about to be pushed):
$secrets"

# Everything the push publishes, not only the final diff: the commits, and file names that some
# commit touched but the final diff does not show (added then removed, or changed then reverted).
# Touched names include deletions here, as before.
touched_all=$(git log --no-renames --name-only -z --pretty=format: "$fork..HEAD" | tr '\0' '\n' | sed '/^$/d' | LC_ALL=C sort -u)
final_sorted=$(printf '%s' "$final_names" | LC_ALL=C sort -u)
extra=$(LC_ALL=C comm -23 <(printf '%s\n' "$touched_all") <(printf '%s\n' "$final_sorted") | sed '/^$/d' | display)
commit_count=$(git rev-list --no-merges --count "$fork..HEAD")
# Credentials are hidden BEFORE any cut: a cut between a credential and its @host would leave it visible.
commit_lines=$(git log --no-merges --pretty='format:%h %s' "$fork..HEAD" | display | redact)

# Sizes are counted in bytes (LC_ALL=C): the plugin counts UTF-16 units, which are never more than bytes.
bytes() { printf '%s' "$1" | LC_ALL=C wc -c | tr -d ' '; }

# Commit list: each line cut to 100 characters (the text is already redacted), as many lines as fit
# in $1 bytes, then a count of the rest.
commit_list() {
  local max=$1 line out="" shown=0 used=0 n
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [ "${#line}" -le 100 ] || line="${line:0:99}…"
    n=$(bytes "$line")
    [ $((used + n + 1)) -le "$max" ] || break
    out+="$line"$'\n'; used=$((used + n + 1)); shown=$((shown + 1))
  done <<<"$commit_lines"
  [ "$shown" -ge "$commit_count" ] || out+="... and $((commit_count - shown)) more commit(s) not shown"
  printf '%s' "${out%$'\n'}"
}

# The plugin keeps the last 4000 UTF-16 units of output (never more than the bytes): keep the whole
# result line under 3400 bytes. files and extra go to clip raw: clip hides credentials, then cuts.
# The final line is measured here (as emit serializes it) and the budgets shrink BEFORE emit is called:
# JSON escaping of backslashes and quotes can nearly double a clipped field. emit dies only as a last resort.
fmax=1400 cmax=600 emax=400
build() {
  outputs=$(jq -cn --arg tree "$tree" --arg branch "$BRANCH" --arg head "$head" --arg repo "$REPO" \
    --arg files "$(clip "$fmax" "$files")" \
    --arg commits "$(or_none "$(commit_list "$cmax")")" --arg count "$commit_count" \
    --arg extra "$(or_none "$(clip "$emax" "$extra")")" \
    '{tree: $tree, files: $files, commits: $commits, commit_count: $count, extra_files: $extra, approved_branch: $branch, approved_head: $head, approved_repo: $repo}')
  summary="snapshot $tree on $BRANCH at $head"
}
while :; do
  build
  fit_line "$summary" "$outputs" || [ "$fmax" -le 1 ] || { fmax=$((fmax / 2)); cmax=$((cmax / 2)); emax=$((emax / 2)); continue; }
  break
done
emit "" "$summary" "$outputs"
