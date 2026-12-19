#!/usr/bin/env bash
# One look at the Release workflow for the tag. 75 = still running.
. "$(dirname "$0")/lib.sh"

version=${PLAYBOOK_INPUT_VERSION:?}
approved_repo=${PLAYBOOK_INPUT_APPROVED_REPO:?}
merge_commit=${PLAYBOOK_INPUT_MERGE_COMMIT:?}
tag="v$version"
origin_repo
# Look where the human approved, at the commit the tag step tagged, not at whatever origin says now.
[ "$(_lower "$REPO")" = "$(_lower "$approved_repo")" ] ||
  die "origin is now $REPO, but $approved_repo was approved; not looking at its releases"
[[ $merge_commit =~ ^[0-9a-f]{40}$ ]] || die "the merge step reported no commit id"
runs=$(gh run list --repo "$REPO" --workflow release.yml --limit 30 --json headBranch,headSha,status,conclusion,url) || not_yet "gh run list failed; retrying"
run=$(jq -c --arg tag "$tag" '[.[] | select(.headBranch == $tag)] | first // empty' <<<"$runs")
[ -n "$run" ] || not_yet "no Release run for $tag yet"
rows=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}") || not_yet "could not read $tag from origin; retrying"
# Exact ref names only (ls-remote patterns also match suffixes). An annotated tag's peeled row names the commit; a lightweight tag has only the plain row.
tagged=$(awk -F'\t' -v p="refs/tags/$tag^{}" '$2 == p {print $1}' <<<"$rows")
[ -n "$tagged" ] || tagged=$(awk -F'\t' -v p="refs/tags/$tag" '$2 == p {print $1}' <<<"$rows")
[ "$tagged" = "$merge_commit" ] || die "$tag on origin does not point at the approved merge commit $merge_commit (it points at ${tagged:-nothing}); not reporting a release. Do not move or re-push $tag."
[ "$(jq -r .headSha <<<"$run")" = "$merge_commit" ] || die "the Release run for $tag is not the approved merge commit $merge_commit (it ran $(jq -r .headSha <<<"$run")). Do not move or re-push $tag."
[ "$(jq -r .status <<<"$run")" = completed ] || not_yet "Release run is $(jq -r .status <<<"$run")"
[ "$(jq -r .conclusion <<<"$run")" = success ] || die "the Release run did not succeed: $(jq -r .url <<<"$run"). Do not move or re-push $tag."

release=$(gh release view "$tag" --repo "$REPO" --json url,isDraft,isPrerelease) || die "the run succeeded but there is no release for $tag"
[ "$(jq -r '.isDraft or .isPrerelease' <<<"$release")" = false ] || die "$tag is a draft or prerelease"
outputs=$(jq -c '{release_url: .url}' <<<"$release")
emit "" "released $(jq -r .url <<<"$release")" "$outputs"
