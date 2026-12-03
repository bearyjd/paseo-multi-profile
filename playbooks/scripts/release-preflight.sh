#!/usr/bin/env bash
# release.mjs prepare needs a clean main equal to origin/main. Checks that first; changes nothing.
. "$(dirname "$0")/lib.sh"

[ "$(git branch --show-current)" = main ] || die "start this playbook in the main checkout, with main checked out"
require_clean_tree
gh auth status >/dev/null 2>&1 || die "gh is not authenticated for the Paseo daemon"
# owner/repo of origin, as release.mjs derives it; gh is always told which repository to use.
# shellcheck disable=SC2016  # the ${...} in the script are JavaScript template literals
repo=$(node --input-type=module -e '
  import { parseRepo } from "./scripts/lib/release-core.mjs";
  const r = parseRepo(process.argv[1]);
  if (!r) process.exit(1);
  process.stdout.write(`${r.owner}/${r.repo}`);
' "$(git remote get-url origin)") || die "cannot parse the origin url as a GitHub repository"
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

# The last release is the newest version tag on main that has a published stable release. The set of
# published stable release tags comes from one paginated call, so any number of newer drafts,
# prereleases or release-less tags cannot push it out of view. Newer tags outside the set are
# skipped and reported, so their changes are not left out of the audit.
published=$(gh api --paginate "repos/$repo/releases" --jq '.[] | select(.draft == false and .prerelease == false) | .tag_name') ||
  die "could not list the published releases of $repo"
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
done < <(git tag --list 'v[0-9]*' --merged origin/main --sort=-v:refname)
warning=none
if [ -n "$skipped" ]; then
  warning="tag(s) on main with no published release, skipped:$skipped"
  [ -n "$last_tag" ] || warning="$warning (none of the $checked version tags on main has one)"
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
