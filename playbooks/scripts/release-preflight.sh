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
last_tag=$(git tag --list 'v[0-9]*' --merged origin/main --sort=-v:refname | sed -n 1p)

outputs=$(jq -cn --arg unreleased "$unreleased" --arg last_tag "$last_tag" '{unreleased: $unreleased, last_tag: $last_tag}')
emit "" "main is clean at $(git rev-parse --short HEAD); last release ${last_tag:-none}" "$outputs"
