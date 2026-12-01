#!/usr/bin/env bash
# Moves the rolling dev-latest tag to a commit and refreshes its prerelease. Never moves it backwards.
# usage: dev-publish.sh <full sha>
# Needs GH_TOKEN, GITHUB_REPOSITORY and a full-history checkout. Safe to rerun.
set -euo pipefail

TARGET="${1:?usage: dev-publish.sh <full sha>}"

fail() {
  echo "::error::$1"
  exit 1
}

out=$(git ls-remote origin refs/tags/dev-latest) || fail "dev-latest lookup failed"
cur=""
if [ -n "$out" ]; then
  cur=$(cut -f1 <<<"$out" | head -1)
fi

if [ "$cur" != "$TARGET" ]; then
  if [ -n "$cur" ]; then
    git fetch --no-tags origin "$cur" || fail "cannot fetch current dev-latest $cur; investigate"
    behind=0
    git merge-base --is-ancestor "$cur" "$TARGET" || behind=$?
    if [ "$behind" -ne 0 ]; then
      ahead=0
      git merge-base --is-ancestor "$TARGET" "$cur" || ahead=$?
      if [ "$behind" -eq 1 ] && [ "$ahead" -eq 0 ]; then
        echo "::notice::dev-latest is already at newer $cur; skipping"
        exit 0
      fi
      fail "dev-latest $cur and $TARGET are unrelated; not moving the tag. A human decides."
    fi
  fi
  git tag -f dev-latest "$TARGET"
  # An empty expected value means the tag must not exist yet.
  git push --force-with-lease="refs/tags/dev-latest:${cur}" origin refs/tags/dev-latest
fi

version=$(git show "$TARGET:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
title="Dev build ${TARGET::7} (after v${version})"
notes="Rolling prerelease built from \`dev\` at ${TARGET}. It is replaced on every push to dev. Install with \`paseo plugin install github:${GITHUB_REPOSITORY} --ref dev-latest\`. For a stable version use the latest release."

if err=$(gh release view dev-latest --repo "$GITHUB_REPOSITORY" 2>&1 >/dev/null); then
  # Deleting the tag turns the release into a draft, which an edit alone would leave hidden.
  gh release edit dev-latest --repo "$GITHUB_REPOSITORY" --title "$title" --notes "$notes" --prerelease --draft=false
elif grep -q "release not found" <<<"$err"; then
  gh release create dev-latest --repo "$GITHUB_REPOSITORY" --title "$title" --notes "$notes" --prerelease --verify-tag
else
  fail "release lookup failed: $err"
fi
