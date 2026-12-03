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
run_redacted node scripts/release.mjs lint || die "CHANGELOG.md does not pass the lint"

unreleased=$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { unreleasedBody } from "./scripts/lib/changelog.mjs";
  process.stdout.write(unreleasedBody(readFileSync("CHANGELOG.md", "utf8")));
') || die "could not read the Unreleased section"

# The last release is the newest version tag on main that has a published release. Each candidate
# tag (newest first, at most 30) is checked on its own, so many newer drafts or prereleases cannot
# push the published release out of view. A tag with no release, a draft or a prerelease is skipped
# and reported, so its changes are not left out of the audit.
last_tag=""
skipped=""
checked=0
while IFS= read -r tag; do
  [ -n "$tag" ] || continue
  [ "$checked" -lt 30 ] || break
  checked=$((checked + 1))
  if view=$(gh release view "$tag" --json isDraft,isPrerelease 2>&1); then
    if jq -e '(.isDraft | not) and (.isPrerelease | not)' <<<"$view" >/dev/null; then
      last_tag=$tag
      break
    fi
  else
    case $view in
      *"release not found"*) ;;
      *) die "could not look up the release for $tag: $view" ;;
    esac
  fi
  skipped="$skipped $tag"
done < <(git tag --list 'v[0-9]*' --merged origin/main --sort=-v:refname)
warning=none
if [ -n "$skipped" ]; then
  warning="tag(s) on main with no published release, skipped:$skipped"
  [ -n "$last_tag" ] || warning="$warning (checked the newest $checked tags)"
fi

main_sha=$(git rev-parse HEAD)
# The plugin keeps only the last 4000 characters of output, so the final line stays under 3500.
build() {
  local outputs
  outputs=$(jq -cn --arg unreleased "$(or_none "$(clip "$1" "$unreleased")")" --arg last_tag "$(or_none "$last_tag")" \
    --arg main_sha "$main_sha" --arg warning "$(or_none "$(clip 300 "$warning")")" \
    '{unreleased: $unreleased, last_tag: $last_tag, main_sha: $main_sha, tag_warning: $warning}')
  emit "" "main is clean at $(git rev-parse --short HEAD); last published release ${last_tag:-none}" "$outputs"
}
line=$(build 1500)
[ "${#line}" -le 3500 ] || line=$(build 500)
printf '%s\n' "$line"
