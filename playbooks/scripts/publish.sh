#!/usr/bin/env bash
# Commits the approved tree, pushes the branch and opens (or reuses) its pull request.
# Runs only after the human's ship gate. Safe to run again.
. "$(dirname "$0")/lib.sh"

base=${PLAYBOOK_INPUT_BASE:?}
tree=${PLAYBOOK_INPUT_TREE:?}
approved_branch=${PLAYBOOK_INPUT_APPROVED_BRANCH:?}
approved_head=${PLAYBOOK_INPUT_APPROVED_HEAD:?}
title=${PLAYBOOK_INPUT_PR_TITLE:?}
message=${PLAYBOOK_INPUT_COMMIT_MESSAGE:?}
body=${PLAYBOOK_INPUT_PR_BODY:?}

scripts_unchanged "$base" fork
origin_repo
approved_repo=${PLAYBOOK_INPUT_APPROVED_REPO:?}
# Origin may have been repointed (for example to a fork) since the human approved: refuse then.
[ "$(printf '%s' "$REPO" | tr '[:upper:]' '[:lower:]')" = "$(printf '%s' "$approved_repo" | tr '[:upper:]' '[:lower:]')" ] ||
  die "origin is now $REPO, but $approved_repo was approved; nothing was done"
feature_branch "$base"
branch=$BRANCH
[ "$branch" = "$approved_branch" ] || die "now on $branch, but $approved_branch was approved; nothing was committed"
# release_commit SHA: SHA is a single commit on the approved head that carries the approved message
# (compared as git stores it: git stripspace is what git commit -F applies). The tree is checked separately.
release_commit() {
  local c=$1 have_msg want_msg
  [ "$(git rev-list --parents -n 1 "$c" | wc -w)" -eq 2 ] || return 1
  [ "$(git rev-parse -q --verify "$c^" 2>/dev/null || true)" = "$approved_head" ] || return 1
  have_msg=$(git log -1 --format=%B "$c" | git stripspace)
  want_msg=$(printf '%s\n' "$message" | git stripspace)
  [ "$have_msg" = "$want_msg" ]
}

# The commit is read once and every check below is made on that id, which is also what gets pushed.
sha=$(git rev-parse HEAD)
if [ "$sha" != "$approved_head" ]; then
  # Allowed only when this script already committed the approved tree and message on top of the approved head.
  { [ "$(git rev-parse "$sha^{tree}")" = "$tree" ] && release_commit "$sha"; } ||
    die "$branch moved since approval (approved $approved_head, now $sha); nothing was committed"
fi

now=$(worktree_tree)
[ "$now" = "$tree" ] || die "the working tree changed since approval (approved $tree, now $now); nothing was committed"
git add -A
[ "$(git write-tree)" = "$tree" ] || die "staged content differs from the approved tree; nothing was committed"
if [ "$(git rev-parse "$sha^{tree}")" != "$tree" ]; then
  printf '%s\n' "$message" | run_redacted git commit --quiet -F - || die "git commit failed"
  sha=$(git rev-parse HEAD)
  [ "$(git rev-parse "$sha^{tree}")" = "$tree" ] || die "a commit hook changed the content; committed locally, not pushed"
  release_commit "$sha" || die "the new commit $sha is not the approved commit on $approved_head (a hook or another process changed the branch); committed locally, not pushed"
fi
# Push that exact commit: the branch name may have moved since the checks above.
run_redacted git -c push.followTags=false push --quiet --no-follow-tags -u origin "$sha:refs/heads/$branch" || die "git push failed"

find_prs() {
  gh pr list --repo "$REPO" --head "$branch" --base "$base" --state open --limit 100 \
    --json number,url,isCrossRepository --jq '[.[] | select(.isCrossRepository | not)]'
}
prs=$(find_prs) || die "pushed $sha, but the pull request lookup failed"
note="reused the open pull request (its title and body were not changed)"
if [ "$(jq length <<<"$prs")" -eq 0 ]; then
  printf '%s\n' "$body" | run_redacted gh pr create --repo "$REPO" --base "$base" --head "$branch" --title "$title" --body-file - ||
    die "pushed $sha, but gh pr create failed"
  prs=$(find_prs) || die "pull request created, but the lookup failed"
  note="opened a pull request"
fi
[ "$(jq length <<<"$prs")" -eq 1 ] || die "expected one open pull request from $branch into $base, found $(jq length <<<"$prs")"

outputs=$(jq -c --arg sha "$sha" '.[0] | {pr_number: .number, pr_url: .url, head_sha: $sha}' <<<"$prs")
emit "" "$note: $(jq -r '.[0].url' <<<"$prs")" "$outputs"
