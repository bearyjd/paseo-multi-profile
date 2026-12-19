#!/usr/bin/env bash
# release.mjs prepare needs a clean main equal to origin/main. Checks that first; changes nothing.
. "$(dirname "$0")/lib.sh"

[ "$(git branch --show-current)" = main ] || die "start this playbook in the main checkout, with main checked out"
require_clean_tree
gh auth status >/dev/null 2>&1 || die "gh is not authenticated for the Paseo daemon"
# owner/repo of origin (refuses a different GH_REPO); every gh call below passes --repo "$REPO".
origin_repo
# Version tags only: fetching all tags fails once the rolling dev-latest tag has moved.
git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main 'refs/tags/v*:refs/tags/v*' || die "fetch failed"
[ "$(git rev-parse HEAD)" = "$(git rev-parse refs/remotes/origin/main)" ] || die "main differs from origin/main: run git pull --ff-only"
# The clean-tree check above misses a file git is told to assume unchanged or skip, and ignored files.
# Neither may reach the helpers below: scripts/ and the package files must be exactly what main holds.
paths_plain "refusing to run the helpers of this checkout" scripts package.json package-lock.json
[ -f scripts/release.mjs ] || die "scripts/release.mjs is missing"
run_redacted node scripts/release.mjs lint || die "CHANGELOG.md does not pass the lint"

unreleased=$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { unreleasedBody } from "./scripts/lib/changelog.mjs";
  process.stdout.write(unreleasedBody(readFileSync("CHANGELOG.md", "utf8")));
') || die "could not read the Unreleased section"

# The last release is the newest version tag on main that has a published stable release. The set of
# published stable release tags comes from one paginated call, so any number of newer drafts,
# prereleases or release-less tags cannot push it out of view. Newer tags outside the set are
# skipped and reported, so their changes are not left out of the audit.
published=$(gh api --paginate "repos/$REPO/releases" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') ||
  die "could not list the published releases of $REPO"
last_tag=""
skipped=""
checked=0
while IFS= read -r tag; do
  [ -n "$tag" ] || continue
  checked=$((checked + 1))
  if grep -Fxq -- "$tag" <<<"$published"; then
    last_tag=$tag
    break
  fi
  skipped="$skipped $tag"
done < <(git tag --list 'v[0-9]*' --merged refs/remotes/origin/main --sort=-v:refname)
warning=none
if [ -n "$skipped" ]; then
  warning="tag(s) on main with no published release, skipped:$skipped"
  [ -n "$last_tag" ] || warning="$warning (none of the $checked version tags on main has one)"
fi

main_sha=$(git rev-parse HEAD)
# The plugin keeps only the last 4000 UTF-16 units of output. Bytes are never fewer than units, so
# the final line is kept under 3500 BYTES. clip redacts credentials in the raw text first, then cuts.
# build_outputs BUDGET: the declared outputs as compact JSON, the unreleased text clipped to BUDGET bytes.
build_outputs() {
  jq -cn --arg unreleased "$(or_none "$(clip "$1" "$unreleased")")" --arg last_tag "$(or_none "$last_tag")" \
    --arg main_sha "$main_sha" --arg warning "$(or_none "$(clip 300 "$warning")")" \
    '{unreleased: $unreleased, last_tag: $last_tag, main_sha: $main_sha, tag_warning: $warning}'
}
# The serialized size is measured the way emit builds the line (JSON escaping can nearly double a
# name full of quotes or backslashes), and the budget shrinks BEFORE emit, which dies when the
# outputs alone are too long. Leaves room for the summary. emit's own refusal is the last resort.
summary="main is clean at $(git rev-parse --short HEAD); last published release ${last_tag:-none}"
outputs=""
for budget in 1500 500 100 0; do
  outputs=$(build_outputs "$budget")
  size=$(jq -cn --argjson o "$outputs" --arg s "$summary" '{summary: $s, outputs: $o}' | LC_ALL=C wc -c | tr -d ' ')
  [ "$size" -le 3300 ] && break
done
emit "" "$summary" "$outputs"
