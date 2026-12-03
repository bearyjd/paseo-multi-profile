#!/usr/bin/env bash
# release.mjs prepare needs a clean main equal to origin/main. Checks that first; changes nothing.
. "$(dirname "$0")/lib.sh"

[ "$(git branch --show-current)" = main ] || die "start this playbook in the main checkout, with main checked out"
require_clean_tree
gh auth status >/dev/null 2>&1 || die "gh is not authenticated for the Paseo daemon"
# Version tags only: fetching all tags fails once the rolling dev-latest tag has moved.
git fetch --quiet origin main 'refs/tags/v*:refs/tags/v*' || die "fetch failed"
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || die "main differs from origin/main: run git pull --ff-only"
[ -f scripts/release.mjs ] || die "scripts/release.mjs is missing"
node scripts/release.mjs lint >&2 || die "CHANGELOG.md does not pass the lint"

unreleased=$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { unreleasedBody } from "./scripts/lib/changelog.mjs";
  process.stdout.write(unreleasedBody(readFileSync("CHANGELOG.md", "utf8")));
') || die "could not read the Unreleased section"

# The last release is the newest version tag on main that has a published release. A tag whose
# Release workflow failed is skipped (and reported), so its changes are not left out of the audit.
releases=$(gh release list --limit 100 --json tagName,isDraft,isPrerelease) || die "could not list releases"
last_tag=""
skipped=""
while IFS= read -r tag; do
  [ -n "$tag" ] || continue
  if jq -e --arg t "$tag" 'any(.[]; .tagName == $t and (.isDraft | not) and (.isPrerelease | not))' <<<"$releases" >/dev/null; then
    last_tag=$tag
    break
  fi
  skipped="$skipped $tag"
done < <(git tag --list 'v[0-9]*' --merged origin/main --sort=-v:refname)
warning=none
[ -z "$skipped" ] || warning="tag(s) on main with no published release, skipped:$skipped"

main_sha=$(git rev-parse HEAD)
outputs=$(jq -cn --arg unreleased "$(or_none "$unreleased")" --arg last_tag "$(or_none "$last_tag")" \
  --arg main_sha "$main_sha" --arg warning "$warning" \
  '{unreleased: $unreleased, last_tag: $last_tag, main_sha: $main_sha, tag_warning: $warning}')
emit "" "main is clean at $(git rev-parse --short HEAD); last published release ${last_tag:-none}" "$outputs"
