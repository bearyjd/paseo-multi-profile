#!/usr/bin/env bash
# One look at the Release workflow for the tag. 75 = still running.
. "$(dirname "$0")/lib.sh"

version=${PLAYBOOK_INPUT_VERSION:?}
tag="v$version"
origin_repo
runs=$(gh run list --repo "$REPO" --workflow release.yml --limit 30 --json headBranch,status,conclusion,url) || not_yet "gh run list failed; retrying"
run=$(jq -c --arg tag "$tag" '[.[] | select(.headBranch == $tag)] | first // empty' <<<"$runs")
[ -n "$run" ] || not_yet "no Release run for $tag yet"
[ "$(jq -r .status <<<"$run")" = completed ] || not_yet "Release run is $(jq -r .status <<<"$run")"
[ "$(jq -r .conclusion <<<"$run")" = success ] || die "the Release run did not succeed: $(jq -r .url <<<"$run"). Do not move or re-push $tag."

release=$(gh release view "$tag" --repo "$REPO" --json url,isDraft,isPrerelease) || die "the run succeeded but there is no release for $tag"
[ "$(jq -r '.isDraft or .isPrerelease' <<<"$release")" = false ] || die "$tag is a draft or prerelease"
outputs=$(jq -c '{release_url: .url}' <<<"$release")
emit "" "released $(jq -r .url <<<"$release")" "$outputs"
