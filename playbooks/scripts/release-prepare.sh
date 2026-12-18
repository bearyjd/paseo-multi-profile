#!/usr/bin/env bash
# Runs release.mjs prepare (release branch, version bump, changelog, PR), then returns to main.
# Refuses if main moved since the audit. After a restart it adopts the release a previous attempt
# left behind, but only a release this request would produce: the version the requested bump gives,
# a single commit on the audited main whose three files are exactly what release.mjs prepare would
# write from the audited files (writeVersion and rollUnreleased from scripts/lib), except that the
# release date may differ. Either an open pull request, or a pushed branch
# whose pull request was never created (the pull request is then opened here).
#
# Known limit: release.mjs prepare fetches origin/main itself and is shared code, so main can still
# move between the check just before it starts and its own fetch. The result is verified again
# right after it, and a loud failure with undo instructions replaces any silent acceptance.
. "$(dirname "$0")/lib.sh"

bump=${PLAYBOOK_INPUT_BUMP:?}
main_sha=${PLAYBOOK_INPUT_MAIN_SHA:?}

# main_unchanged: origin/main and the local main checkout are both still the audited commit.
main_unchanged() {
  # Into the tracking ref itself, spelled in full: a tag or branch named origin/main cannot shadow it,
  # and a single-branch clone still updates it.
  git fetch --quiet --no-tags origin +refs/heads/main:refs/remotes/origin/main || die "could not fetch origin/main"
  [ "$(git rev-parse refs/remotes/origin/main)" = "$main_sha" ] || return 1
  [ "$(git rev-parse refs/heads/main)" = "$main_sha" ] || return 1
}
main_unchanged || die "main moved since the audit (audited $main_sha, origin/main is $(git rev-parse refs/remotes/origin/main), local main is $(git rev-parse refs/heads/main)); start the release again"

# owner/repo of origin (refuses a different GH_REPO). Every gh call below passes it with --repo.
origin_repo
repo=$REPO

# Checkout state first, before anything is read from it. An interrupted prepare can leave the checkout
# on the release branch (release.mjs switches to it before pushing and opening the pull request), and
# there package.json, package-lock.json and CHANGELOG.md differ from main by design. Return to main only
# from a release/v<semver> branch with a clean tree and a tip that is a single commit on the audited
# main. Any other state that is not main is refused. Nothing is imported or run before this.
current=$(git branch --show-current)
if [ "$current" != main ]; then
  case $current in
    release/v[0-9]*.[0-9]*.[0-9]*) ;;
    *) die "not on main: start this playbook in the main checkout (on ${current:-a detached HEAD})" ;;
  esac
  [ -z "$(git status --porcelain)" ] || die "not on main: the checkout is on $current with uncommitted changes; clean it up and switch to main"
  [ "$(git rev-list --parents -n 1 HEAD)" = "$(git rev-parse HEAD) $main_sha" ] ||
    die "not on main: the checkout is on $current but its tip is not a single commit on the audited main $main_sha; switch to main by hand"
  git switch --quiet main || die "could not switch from $current back to main"
  [ "$(git rev-parse HEAD)" = "$main_sha" ] || die "main is not at the audited commit $main_sha after switching back"
fi

# Nothing from the checkout may be imported (node) or run before it is shown to be the audited main:
# on main, with scripts/, package.json and package-lock.json equal to the audited commit (no edit,
# no staged, untracked or ignored file). Limit: a deliberately malicious helper that is itself part of
# the audited main is not detected.
git diff --quiet "$main_sha" -- scripts package.json package-lock.json &&
  git diff --cached --quiet "$main_sha" -- scripts package.json package-lock.json ||
  die "scripts/, package.json or package-lock.json differ from the audited main $main_sha; refusing to import them. Restore them and start again"
[ -z "$(git ls-files --others -- scripts package.json package-lock.json)" ] ||
  die "untracked or ignored files under scripts/ differ from the audited main $main_sha; refusing to import them. Remove them and start again"

back_to_main() {
  [ "$(git branch --show-current)" = main ] && return 0
  require_clean_tree
  git switch --quiet main || die "could not switch back to main"
}

version=$(git show "$main_sha:package.json" | jq -r .version | node --input-type=module -e '
  import { readFileSync } from "node:fs";
  import { nextVersion } from "./scripts/lib/changelog.mjs";
  const current = readFileSync(0, "utf8").trim();
  try { process.stdout.write(nextVersion(current, process.argv[1])); }
  catch (error) { process.stderr.write(error.message + "\n"); process.exit(1); }
' "$bump") || die "cannot work out the version for bump $bump from package.json on main"
branch="release/v$version"

# The tag must not exist anywhere, on every path (fresh prepare, adopting a pull request, opening the
# pull request for a pushed branch). Version tags only are fetched: dev-latest moves.
git rev-parse -q --verify "refs/tags/v$version" >/dev/null && die "tag v$version already exists locally; refusing to prepare or adopt a release for it"
tags=$(git ls-remote --tags origin "refs/tags/v$version") || die "could not list the tags on origin"
[ -z "$tags" ] || die "tag v$version already exists on origin; refusing to prepare or adopt a release for it"

# release_problem SHA: prints why SHA is not the release this request would prepare, or nothing.
# The commit must be a single commit on the audited main, and its package.json, package-lock.json
# and CHANGELOG.md must equal what release.mjs prepare writes from the audited files, apart from
# the date in the new changelog heading. Nothing else may change.
release_problem() {
  local sha=$1 parents files
  parents=$(git rev-list --parents -n 1 "$sha" 2>/dev/null) || { echo "commit $sha is not available locally"; return; }
  [ "$parents" = "$sha $main_sha" ] || { echo "the commit is not a single commit directly on the audited main"; return; }
  # C locale: the order of the names must not depend on the daemon's locale.
  files=$(git diff --name-only "$main_sha" "$sha" | LC_ALL=C sort | tr '\n' ' ') || { echo "could not compare $sha with the audited main"; return; }
  [ "$files" = "CHANGELOG.md package-lock.json package.json " ] ||
    [ "$files" = "CHANGELOG.md package.json " ] ||
    { echo "it changes files other than package.json, package-lock.json and CHANGELOG.md ($files)"; return; }
  # Modes: the three files keep the audited main's tree entry modes, and the diff shows only M with equal modes.
  local f
  for f in package.json package-lock.json CHANGELOG.md; do
    [ "$(git ls-tree "$main_sha" -- "$f" | awk '{print $1}')" = "$(git ls-tree "$sha" -- "$f" | awk '{print $1}')" ] ||
      { echo "the mode of $f differs from the audited main"; return; }
  done
  git diff --raw --no-renames "$main_sha" "$sha" | awk '{ if (substr($1, 2) != $2 || $5 != "M") bad = 1 } END { exit bad }' ||
    { echo "the diff is not only modifications with unchanged modes"; return; }
  # shellcheck disable=SC2016  # the ${...} in the script are JavaScript template literals
  node --input-type=module -e '
    import { execFileSync } from "node:child_process";
    import { rollUnreleased } from "./scripts/lib/changelog.mjs";
    import { writeVersion } from "./scripts/lib/release-core.mjs";
    const [mainSha, sha, version, repoUrl] = process.argv.slice(1);
    const show = (rev, name) => {
      try {
        return execFileSync("git", ["show", `${rev}:${name}`], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
      } catch {
        return null;
      }
    };
    const problems = [];
    const check = (name, build) => {
      const before = show(mainSha, name);
      const after = show(sha, name);
      if (before === null || after === null) {
        if (before !== after) problems.push(`${name} is added or removed`);
        return;
      }
      try {
        if (build(before, after) !== after) problems.push(`${name} differs from what prepare would write`);
      } catch (error) {
        problems.push(`${name}: ${error.message}`);
      }
    };
    check("package.json", (before) => writeVersion(before, version, "package"));
    check("package-lock.json", (before) => writeVersion(before, version, "lock"));
    check("CHANGELOG.md", (before, after) => {
      const escaped = version.replace(/\./g, "\\.");
      const date = new RegExp(`^## \\[${escaped}\\] - (\\d{4}-\\d{2}-\\d{2})\\r?$`, "m").exec(after)?.[1];
      if (!date) throw new Error(`no "## [${version}] - date" heading`);
      return rollUnreleased(before, version, date, repoUrl);
    });
    if (problems.length > 0) {
      process.stdout.write(`it is not the release prepare would write from the audited main (${problems.join("; ")})`);
    }
  ' "$main_sha" "$sha" "$version" "https://github.com/$repo" 2>&1 || echo "could not check the contents of $sha"
}

# Fail closed: when the list reaches the limit, an older release pull request may be out of view.
all_prs=$(gh pr list --repo "$repo" --base main --state open --limit 1000 --json number,url,headRefName,headRefOid,isCrossRepository) ||
  die "could not list open release pull requests"
[ "$(jq length <<<"$all_prs")" -lt 1000 ] || die "1000 or more open pull requests: the list may be incomplete, so an older release pull request could be hidden. Close some or check by hand"
prs=$(jq -c '[.[] | select((.isCrossRepository | not) and (.headRefName | startswith("release/v")))]' <<<"$all_prs")
case $(jq length <<<"$prs") in
  0) ;;
  1)
    name=$(jq -r '.[0].headRefName' <<<"$prs")
    url=$(jq -r '.[0].url' <<<"$prs")
    [ "$name" = "$branch" ] ||
      die "an open release pull request exists ($url) for $name, but this request ($bump) gives $branch; close it first"
    git fetch --quiet origin "refs/heads/$name" || die "could not fetch $name"
    sha=$(jq -r '.[0].headRefOid' <<<"$prs")
    [ "$(git rev-parse FETCH_HEAD)" = "$sha" ] || die "$name moved while it was being checked; run the step again"
    problem=$(release_problem "$sha")
    [ -z "$problem" ] || die "an open release pull request exists ($url) that is not the release this request would prepare ($problem); close it first"
    back_to_main
    outputs=$(jq -c --arg sha "$sha" --arg v "$version" --arg repo "$repo" '.[0] | {version: $v, pr_url: .url, pr_number: .number, head_sha: $sha, approved_repo: $repo}' <<<"$prs")
    emit "" "adopted the release pull request a previous attempt opened: $url" "$outputs"
    exit 0
    ;;
  *) die "several open release pull requests; close all but one: $(jq -r 'map(.url) | join(" ")' <<<"$prs")" ;;
esac

# No open pull request. A previous attempt may have pushed the branch and stopped before creating it.
remote=$(git ls-remote --heads origin "refs/heads/$branch") || die "could not list remote branches"
if [ -n "$remote" ]; then
  git fetch --quiet origin "refs/heads/$branch" || die "could not fetch $branch"
  sha=$(git rev-parse FETCH_HEAD)
  problem=$(release_problem "$sha")
  [ -z "$problem" ] || die "branch $branch is already on the remote without a pull request, and it is not the release this request would prepare ($problem). Delete it (git push --force-with-lease=refs/heads/$branch:$sha origin :refs/heads/$branch) or open its pull request by hand"
  body=$(git show "$sha:CHANGELOG.md" | node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { findSection } from "./scripts/lib/changelog.mjs";
    try { process.stdout.write(findSection(readFileSync(0, "utf8"), process.argv[1]).body); }
    catch (error) { process.stderr.write(error.message + "\n"); process.exit(1); }
  ' "$version") || die "no changelog section for $version on $branch"
  created=$(gh pr create --repo "$repo" --base main --head "$branch" --title "Release $version" \
    --body "$body

After merge: npm run release:tag -- $version") || die "could not open the pull request for the pushed branch $branch"
  url=$(printf '%s\n' "$created" | grep -E '^https://.*/pull/[0-9]+$' | tail -n 1 || true)
  [ -n "$url" ] || die "could not read the pull request url from: $created"
  back_to_main
  outputs=$(jq -cn --arg version "$version" --arg url "$url" --arg sha "$sha" --arg repo "$repo" --argjson number "${url##*/}" \
    '{version: $version, pr_url: $url, pr_number: $number, head_sha: $sha, approved_repo: $repo}')
  emit "" "opened $url for the branch a previous attempt pushed ($version)" "$outputs"
  exit 0
fi

log=$(mktemp)
trap 'rm -f "$log"' EXIT
main_unchanged || die "main moved just before prepare started; start the release again"
code=0
out=$(node scripts/release.mjs prepare "$bump" 2>"$log") || code=$?
[ "$code" -eq 0 ] || die "release prepare exited $code. Check the repository before rerunning:
$(clip 1500 "$(cat "$log")")"

version=$(printf '%s\n' "$out" | sed -n 's/^next: npm run release:tag -- //p')
url=$(printf '%s\n' "$out" | grep -E '^https://.*/pull/[0-9]+$' | tail -n 1 || true)
[ -n "$version" ] && [ -n "$url" ] || die "could not read the version and pull request from:
$(clip 1500 "$out")"
sha=$(git rev-parse "refs/heads/release/v$version")
git switch --quiet main || printf 'warning: could not switch back to main\n' >&2

# release.mjs fetched origin/main on its own: confirm it prepared from the audited commit.
problem=$(release_problem "$sha")
if [ -n "$problem" ] || ! main_unchanged; then
  die "main moved while prepare ran, so $url may not be based on the audited commit (${problem:-main changed}). Undo: close $url, run git push --force-with-lease=refs/heads/release/v$version:$sha origin :refs/heads/release/v$version (deletes the remote branch only if it is still $sha) and [ \"\$(git rev-parse refs/heads/release/v$version)\" = $sha ] && git branch -D release/v$version (deletes the local branch only if it is still $sha), then start the release again"
fi

outputs=$(jq -cn --arg version "$version" --arg url "$url" --arg sha "$sha" --arg repo "$repo" --argjson number "${url##*/}" \
  '{version: $version, pr_url: $url, pr_number: $number, head_sha: $sha, approved_repo: $repo}')
emit "" "opened $url for $version" "$outputs"
