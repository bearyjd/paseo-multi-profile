#!/usr/bin/env bash
# Runs release.mjs prepare (release branch, version bump, changelog, PR), then returns to main.
# Refuses if main moved since the audit. If a restart left a release PR that was prepared from the
# audited main, adopts it instead of failing on the existing branch.
. "$(dirname "$0")/lib.sh"

bump=${PLAYBOOK_INPUT_BUMP:?}
main_sha=${PLAYBOOK_INPUT_MAIN_SHA:?}

git fetch --quiet origin main || die "could not fetch origin/main"
[ "$(git rev-parse origin/main)" = "$main_sha" ] ||
  die "main moved since the audit ($main_sha is now $(git rev-parse origin/main)); start the release again"

back_to_main() {
  [ "$(git branch --show-current)" = main ] && return 0
  require_clean_tree
  git switch --quiet main || die "could not switch back to main"
}

prs=$(gh pr list --base main --state open --limit 100 --json number,url,headRefName,headRefOid,isCrossRepository \
  --jq '[.[] | select((.isCrossRepository | not) and (.headRefName | startswith("release/v")))]') ||
  die "could not list open release pull requests"
case $(jq length <<<"$prs") in
  0) ;;
  1)
    name=$(jq -r '.[0].headRefName' <<<"$prs")
    git fetch --quiet origin "refs/heads/$name" || die "could not fetch $name"
    sha=$(jq -r '.[0].headRefOid' <<<"$prs")
    [ "$(git rev-parse "$sha^")" = "$main_sha" ] ||
      die "an open release pull request exists ($(jq -r '.[0].url' <<<"$prs")) that was not prepared from the audited main; close it first"
    back_to_main
    outputs=$(jq -c --arg sha "$sha" '.[0] | {version: (.headRefName | ltrimstr("release/v")), pr_url: .url, pr_number: .number, head_sha: $sha}' <<<"$prs")
    emit "" "adopted the release pull request a previous attempt opened: $(jq -r '.[0].url' <<<"$prs")" "$outputs"
    exit 0
    ;;
  *) die "several open release pull requests; close all but one: $(jq -r 'map(.url) | join(" ")' <<<"$prs")" ;;
esac

[ "$(git branch --show-current)" = main ] || die "not on main"
log=$(mktemp)
trap 'rm -f "$log"' EXIT
code=0
out=$(node scripts/release.mjs prepare "$bump" 2>"$log") || code=$?
[ "$code" -eq 0 ] || die "release prepare exited $code. Check the repository before rerunning:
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
