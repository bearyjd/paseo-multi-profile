#!/usr/bin/env bash
# Runs release.mjs prepare (release branch, version bump, changelog, PR), then returns to main.
. "$(dirname "$0")/lib.sh"

bump=${PLAYBOOK_INPUT_BUMP:?}
log=$(mktemp)
trap 'rm -f "$log"' EXIT
code=0
out=$(node scripts/release.mjs prepare "$bump" 2>"$log") || code=$?
[ "$code" -eq 0 ] || die "release prepare exited $code. Do not rerun before reading this:
$(cat "$log")"

version=$(printf '%s\n' "$out" | sed -n 's/^next: npm run release:tag -- //p')
url=$(printf '%s\n' "$out" | grep -E '^https://.*/pull/[0-9]+$' | tail -n 1 || true)
[ -n "$version" ] && [ -n "$url" ] || die "could not read the version and pull request from:
$out"
sha=$(git rev-parse "refs/heads/release/v$version")
git switch --quiet main || printf 'warning: could not switch back to main\n' >&2

outputs=$(jq -cn --arg version "$version" --arg url "$url" --arg sha "$sha" --argjson number "${url##*/}" \
  '{version: $version, pr_url: $url, pr_number: $number, head_sha: $sha}')
emit "" "opened $url for $version" "$outputs"
