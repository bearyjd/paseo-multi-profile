#!/usr/bin/env bash
# Commits the approved tree, pushes the branch and opens (or reuses) its pull request.
# Runs only after the human's ship gate. Safe to run again.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
tree=${PLAYBOOK_INPUT_TREE:?}
title=${PLAYBOOK_INPUT_PR_TITLE:?}
message=${PLAYBOOK_INPUT_COMMIT_MESSAGE:?}
body=${PLAYBOOK_INPUT_PR_BODY:?}
branch=$(feature_branch "$base") || { printf '%s\n' "$branch"; exit 1; }

now=$(worktree_tree)
[ "$now" = "$tree" ] || die "the working tree changed since approval (approved $tree, now $now); nothing was committed"
git add -A
[ "$(git write-tree)" = "$tree" ] || die "staged content differs from the approved tree; nothing was committed"
if [ "$(git rev-parse 'HEAD^{tree}')" != "$tree" ]; then
  printf '%s\n' "$message" | git commit --quiet -F - >&2 || die "git commit failed"
fi
[ "$(git rev-parse 'HEAD^{tree}')" = "$tree" ] || die "a commit hook changed the content; committed locally, not pushed"
sha=$(git rev-parse HEAD)
git push --quiet -u origin "refs/heads/$branch:refs/heads/$branch" >&2 || die "git push failed"

find_prs() {
  gh pr list --head "$branch" --base "$base" --state open --limit 100 \
    --json number,url,isCrossRepository --jq '[.[] | select(.isCrossRepository | not)]'
}
prs=$(find_prs) || die "pushed $sha, but the pull request lookup failed"
note="reused the open pull request (its title and body were not changed)"
if [ "$(jq length <<<"$prs")" -eq 0 ]; then
  printf '%s\n' "$body" | gh pr create --base "$base" --head "$branch" --title "$title" --body-file - >&2 ||
    die "pushed $sha, but gh pr create failed"
  prs=$(find_prs) || die "pull request created, but the lookup failed"
  note="opened a pull request"
fi
[ "$(jq length <<<"$prs")" -eq 1 ] || die "expected one open pull request from $branch into $base, found $(jq length <<<"$prs")"

outputs=$(jq -c --arg sha "$sha" '.[0] | {pr_number: .number, pr_url: .url, head_sha: $sha}' <<<"$prs")
emit "" "$note: $(jq -r '.[0].url' <<<"$prs")" "$outputs"
