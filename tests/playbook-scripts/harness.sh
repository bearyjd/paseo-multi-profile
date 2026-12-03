#!/usr/bin/env bash
# Runs every playbooks/scripts/*.sh (except check.sh's npm run) against a throwaway repository,
# with fake gh and paseo commands. Prints "ok" / "FAIL" lines and "passed N failed M".
# Usage: harness.sh <repository root> <seed directory>
# The seed directory holds a copy of the repository's files (the wrapper tests/playbook-scripts.test.mjs
# builds it with node). If HARNESS_RESULTS names a file, each successful script result is appended
# there as "script-file-name<TAB>last stdout line".
ROOT=$(cd "$1" && pwd)
SEEDSRC=$(cd "${2:?usage: harness.sh <repository root> <seed directory>}" && pwd)
HERE=$ROOT/tests/playbook-scripts
SC=$ROOT/playbooks/scripts
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export FAKE=$T/fake PATH=$HERE/bin:$PATH
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0
mkdir -p "$FAKE"
pass=0; fail=0; last=""

# expect <name> <want-exit> <pattern> <script> [VAR=value...]: runs the script in the clone.
expect() {
  local name=$1 want=$2 pat=$3 script=$4 out code; shift 4
  out=$(env "$@" "$SC/$script" 2>"$FAKE/err"); code=$?
  lastout=$out
  last=$(tail -n 1 <<<"$out")
  [ "$code" != 0 ] || [ -z "${HARNESS_RESULTS:-}" ] || printf '%s\t%s\n' "$script" "$last" >>"$HARNESS_RESULTS"
  # The plugin keeps only the last 4000 characters of output: the final line must stay well under that.
  if [ "$code" = "$want" ] && [ "${#last}" -lt 3500 ] && grep -q -- "$pat" <<<"$out $(cat "$FAKE/err")"; then pass=$((pass + 1)); echo "ok   $name"
  else fail=$((fail + 1)); echo "FAIL $name (exit $code, want $want, pattern $pat)"; tail -n 5 <<<"$out"; tail -n 5 "$FAKE/err"; fi
}
# survives <key>...: the last 4000 characters of the last expect's stdout still end in a JSON line
# whose outputs are exactly these keys, each a non-empty string.
survives() {
  local keys; keys=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
  tail -c 4000 <<<"$lastout" | tail -n 1 | jq -e --argjson keys "$keys" \
    '(.outputs | keys) == ($keys | sort) and ([.outputs[] | select((type == "string" and length > 0) | not)] | length) == 0' >/dev/null
}
check() { if eval "$2"; then pass=$((pass + 1)); echo "ok   $1"; else fail=$((fail + 1)); echo "FAIL $1"; fi; }

# A copy of the working tree (tracked and untracked, not ignored; built by the wrapper) as the origin's main.
git init -q --bare -b main "$T/origin.git"
cp -R "$SEEDSRC" "$T/seed"
# The real changelog's Unreleased section changes with every PR: start from an empty one.
awk '/^## \[Unreleased\]/ {print; print ""; skip = 1; next} /^## \[/ {skip = 0} !skip' "$T/seed/CHANGELOG.md" >"$T/seed/CHANGELOG.new" && mv "$T/seed/CHANGELOG.new" "$T/seed/CHANGELOG.md"
git -C "$T/seed" init -q -b main && git -C "$T/seed" add -A && git -C "$T/seed" commit -qm seed
git -C "$T/seed" push -q "$T/origin.git" main
git clone -q "$T/origin.git" "$T/repo"
cd "$T/repo" || exit 1
echo '[]' >"$FAKE/prs.json"
B=PLAYBOOK_INPUT_BASE=main

echo "## lib"
out=$(bash -c '. "$1"; echo "see https://user:s3cret@github.com/o/r.git now" | redact' _ "$SC/lib.sh")
check "redact hides the credential" '! grep -q s3cret <<<"$out" && grep -q "https://\*\*\*@github.com" <<<"$out"'
out=$(bash -c '. "$1"; die "bad https://u:p4ss@h/x"' _ "$SC/lib.sh" 2>&1 || true)
check "die redacts stdout and stderr" '! grep -q p4ss <<<"$out"'
out=$(bash -c '. "$1"; clip 5 abc' _ "$SC/lib.sh")
check "clip leaves short text alone" '[ "$out" = abc ]'
out=$(bash -c '. "$1"; clip 5 abcdefgh' _ "$SC/lib.sh")
check "clip cuts long text and counts the rest" '[ "$out" = "abcde
... (3 more characters omitted)" ]'

out=$(bash -c '. "$1"; emit "" "ok" "{\"u\":\"see https://user:t0k3n@github.com/o/r.git\",\"n\":1}"' _ "$SC/lib.sh")
check "emit redacts a credential inside the outputs" '! grep -q t0k3n <<<"$out" && jq -e ".outputs.u == \"see https://***@github.com/o/r.git\" and .outputs.n == 1" <<<"$out" >/dev/null'
out=$(bash -c '. "$1"; emit "" "ok" "{\"a\":\"https://example.com\",\"b\":\"someone@example.com\"}"' _ "$SC/lib.sh")
check "emit leaves outputs that only look alike intact and valid" 'jq -e ".outputs == {a: \"https://example.com\", b: \"someone@example.com\"}" <<<"$out" >/dev/null'

echo "## ship"
expect "preflight refuses main" 1 "ship from a feature branch" ship-preflight.sh $B
git switch -q -c feat/s
echo s=1 >.env && git add -f .env && git commit -qm env && git rm -q --cached .env && rm .env && git commit -qm "remove env" && echo hi >note.txt
expect "snapshot refuses a secret deleted in a later commit" 1 "look like secrets" snapshot.sh $B
git reset -q --hard origin/main && git clean -fdq

# What the push publishes: every commit, and files a commit touched that the final diff hides.
git switch -q -C feat/e origin/main
echo a >added.txt && echo k >keep.txt && git add -A && git commit -qm "add two files"
git rm -q added.txt && git commit -qm "remove one again"
expect "snapshot lists commits and files the final diff hides" 0 "keep.txt" snapshot.sh $B
check "snapshot reports the file added then removed" '[ "$(jq -r .outputs.extra_files <<<"$last")" = added.txt ]'
check "snapshot lists every commit with its subject" 'jq -r .outputs.commits <<<"$last" | grep -q "remove one again" && jq -r .outputs.commits <<<"$last" | grep -q "add two files"'
check "snapshot final files list leaves out the hidden one" '! jq -r .outputs.files <<<"$last" | grep -q added.txt'
git switch -q -C feat/m origin/main
echo m >m.txt && git add -A && git commit -qm "on branch"
git switch -q -c side origin/main && echo s >s.txt && git add -A && git commit -qm "on side" && git switch -q feat/m
git merge -q --no-ff -m "merge side" side
expect "snapshot refuses a merge commit" 1 "Rebase the branch onto origin/main" snapshot.sh $B
git switch -q -C feat/big origin/main
mkdir big && for n in $(seq 1 250); do echo x >"big/a-fairly-long-file-name-to-fill-the-list-$n.txt"; done
git add -A && git commit -qm "many files"
mkdir gone && for n in $(seq 1 150); do echo x >"gone/transient-file-with-a-long-name-for-the-hidden-list-$n.txt"; done
git add -A && git commit -qm "temporary files" && git rm -rq gone && git commit -qm "drop temporary files"
for n in $(seq 1 40); do git commit -q --allow-empty -m "commit $n with a subject long enough to take some room in the list of commits"; done
expect "snapshot with a huge change stays under the limit" 0 '"tree"' snapshot.sh $B
check "the huge snapshot survives the plugin keeping 4000 characters" 'survives tree files commits extra_files approved_branch approved_head'
check "the huge file list is clipped" '[ "$(jq -r ".outputs.files | length" <<<"$last")" -le 1500 ] && jq -r .outputs.files <<<"$last" | grep -q "more characters omitted"'
git switch -q feat/s && git branch -q -D feat/e feat/m feat/big side && git clean -fdq

# Guard on the playbooks' own files, and what it fetches.
git -C "$T/seed" push -q "$T/origin.git" main:side-branch
git switch -q -c feat/x
expect "the guard refuses an unusable base" 1 "unusable base" check.sh PLAYBOOK_INPUT_BASE="a b"
expect "the guard refuses a base that looks like an option" 1 "unusable base" check.sh PLAYBOOK_INPUT_BASE=--upload-pack=x
expect "preflight refuses a base that looks like an option, before any fetch" 1 "unusable base" ship-preflight.sh PLAYBOOK_INPUT_BASE=--upload-pack=x
expect "preflight refuses such a base also when script changes are allowed" 1 "unusable base" ship-preflight.sh PLAYBOOK_INPUT_BASE=--upload-pack=x PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES=yes
# A git whose diff or ref check fails although the fetch worked: the guard must refuse, not pass.
realgit=$(command -v git)
for failing in diff rev-parse; do
  mkdir -p "$T/fail-$failing"
  printf '#!/usr/bin/env bash\nif [ "$1" = %s ]; then echo "fatal: simulated failure" >&2; exit 128; fi\nexec %s "$@"\n' "$failing" "$realgit" >"$T/fail-$failing/git"
  chmod +x "$T/fail-$failing/git"
done
expect "the guard refuses when the comparison itself fails" 1 "could not compare" check.sh $B PATH="$T/fail-diff:$PATH"
expect "the guard refuses when the base ref cannot be verified" 1 "not a commit" check.sh $B PATH="$T/fail-rev-parse:$PATH"
echo "x" >>tests/playbook-scripts.test.mjs
expect "preflight refuses a changed test" 1 "tests/playbook-scripts.test.mjs" ship-preflight.sh $B
expect "a changed test is allowed when told to" 0 "commit" ship-preflight.sh $B PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES=yes
git checkout -q -- tests/playbook-scripts.test.mjs
echo "x" >>package.json
expect "preflight refuses a changed package.json" 1 "package.json" ship-preflight.sh $B
git checkout -q -- package.json
echo " " >>package-lock.json
expect "preflight refuses a changed package-lock.json" 1 "package-lock.json" ship-preflight.sh $B
git checkout -q -- package-lock.json
echo y >tests/untracked-new-file
expect "preflight refuses an untracked file under tests/" 1 "tests/untracked-new-file" ship-preflight.sh $B
rm tests/untracked-new-file
check "the guard tests left the tree clean" '[ -z "$(git status --porcelain)" ]'
expect "check passes when npm run check passes" 0 "npm run check passed" check.sh $B
touch "$FAKE/npm_fail"
expect "check fails with npm's output when npm run check fails" 1 "simulated failure of npm run check" check.sh $B
rm "$FAKE/npm_fail"
check "the guard fetched only the base branch" '! git rev-parse -q --verify refs/remotes/origin/side-branch >/dev/null'
expect "preflight refuses an empty change" 1 "nothing to ship" ship-preflight.sh $B
echo hi >note.txt; echo more >>README.md
expect "preflight ok" 0 "0 commit" ship-preflight.sh $B
echo "# edit" >>playbooks/scripts/lib.sh
expect "preflight refuses changed scripts" 1 "differ from origin/main" ship-preflight.sh $B
expect "check.sh refuses changed scripts before running npm" 1 "differ from origin/main" check.sh $B
expect "snapshot refuses changed scripts" 1 "differ from origin/main" snapshot.sh $B
expect "preflight allows changed scripts when told to" 0 "0 commit" ship-preflight.sh $B PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES=yes
git checkout -q -- playbooks/scripts/lib.sh
echo s=1 >.env; expect "snapshot refuses .env in the tree" 1 "look like secrets" snapshot.sh $B; rm .env
expect "snapshot ok" 0 "note.txt" snapshot.sh $B
tree=$(jq -r .outputs.tree <<<"$last"); abranch=$(jq -r .outputs.approved_branch <<<"$last"); ahead=$(jq -r .outputs.approved_head <<<"$last")
check "snapshot left the index alone" '[ -z "$(git diff --cached --name-only)" ]'
check "snapshot recorded branch and head" '[ "$abranch" = feat/x ] && [ "$ahead" = "$(git rev-parse HEAD)" ]'
P=($B PLAYBOOK_INPUT_TREE="$tree" PLAYBOOK_INPUT_APPROVED_BRANCH="$abranch" PLAYBOOK_INPUT_APPROVED_HEAD="$ahead" PLAYBOOK_INPUT_PR_TITLE="Add note" PLAYBOOK_INPUT_COMMIT_MESSAGE="Add note" "PLAYBOOK_INPUT_PR_BODY=line1
line2")
echo sneaky >extra.txt; expect "publish refuses a changed tree" 1 "changed since approval" publish.sh "${P[@]}"; rm extra.txt
git switch -q -c other; expect "publish refuses another branch" 1 "was approved" publish.sh "${P[@]}"; git switch -q feat/x; git branch -q -D other
git commit -q --allow-empty -m moved; expect "publish refuses a moved head" 1 "moved since approval" publish.sh "${P[@]}"; git reset -q --soft "$ahead"
check "nothing committed after refusals" '[ "$(git rev-list --count origin/main..HEAD)" = 0 ]'
expect "publish ok" 0 '"pr_number":7' publish.sh "${P[@]}"
sha=$(jq -r .outputs.head_sha <<<"$last")
check "pushed the approved commit" '[ "$(git ls-remote origin refs/heads/feat/x | cut -f1)" = "$sha" ]'
expect "publish rerun reuses the PR" 0 "reused" publish.sh "${P[@]}"
pushed=$(git rev-parse HEAD)
merge_commit=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -p "$ahead" -p "$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -m other)" -m "merge")
git reset -q --hard "$merge_commit"
expect "publish refuses a merge commit on the approved head" 1 "moved since approval" publish.sh "${P[@]}"
git reset -q --hard "$pushed"
cp "$FAKE/prs.json" "$FAKE/prs.one"
echo '[{"number":7,"url":"u","isCrossRepository":false},{"number":8,"url":"v","isCrossRepository":false}]' >"$FAKE/prs.json"
expect "publish refuses two PRs" 1 "found 2" publish.sh "${P[@]}"
cp "$FAKE/prs.one" "$FAKE/prs.json"

C=(PLAYBOOK_INPUT_PR_NUMBER=7 PLAYBOOK_INPUT_HEAD_SHA="$sha" $B)
view() { jq -n --arg sha "${3:-$sha}" --argjson roll "$1" --arg m "${2:-MERGEABLE}" --arg base "${4:-main}" \
  '{state: "OPEN", baseRefName: $base, headRefOid: $sha, mergeable: $m, url: "U", statusCheckRollup: $roll, mergeCommit: null}' >"$FAKE/view.json"; }
ok='{"__typename":"CheckRun","name":"check","workflowName":"CI","status":"COMPLETED","conclusion":"SUCCESS"}'
cr() { jq -cn --arg n "$1" --arg w "$2" --arg s "$3" --arg c "$4" '{__typename: "CheckRun", name: $n, workflowName: $w, status: $s, conclusion: $c}'; }
view '[]'; expect "ci: no checks yet" 75 "waiting for required" wait-ci.sh "${C[@]}"
view "[$(cr check CI IN_PROGRESS "")]"; expect "ci: running" 75 "still running" wait-ci.sh "${C[@]}"
view "[$(cr codecov CI COMPLETED SUCCESS)]"; expect "ci: an unrelated success is not green" 75 "required check" wait-ci.sh "${C[@]}"
view "[$(cr check CI COMPLETED SKIPPED)]"; expect "ci: a skipped required check is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$(cr check CI COMPLETED FAILURE)]"; expect "ci: failure is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view '[{"__typename":"StatusContext","context":"check","state":"PENDING"}]'; expect "ci: pending status" 75 "still running" wait-ci.sh "${C[@]}"
view '[{"__typename":"StatusContext","context":"check","state":"ERROR"}]'; expect "ci: an errored commit status named check is not the CI job either" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$ok,{\"__typename\":\"StatusContext\",\"context\":\"deploy\",\"state\":\"ERROR\"}]"; expect "ci: an errored commit status of another context is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view '[{"__typename":"StatusContext","context":"check","state":"SUCCESS"}]'; expect "ci: a commit status named check is not the CI job" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$(cr check Other COMPLETED SUCCESS)]"; expect "ci: a check run of another workflow is not green" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$(cr check Other COMPLETED SUCCESS)]"; expect "ci: the required workflow can be changed" 0 '"outcome":"green"' wait-ci.sh "${C[@]}" PLAYBOOK_INPUT_REQUIRED_WORKFLOW=Other
view "[$ok]"; expect "ci: the required check of the required workflow is green" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok,$(cr lint CI COMPLETED SKIPPED)]"; expect "ci: green, an optional check may be skipped" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok]" CONFLICTING; expect "ci: conflict" 1 "conflicts" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$(git rev-parse origin/main)"; expect "ci: an older head is GitHub lag, wait" 75 "older head" wait-ci.sh "${C[@]}"
unrelated=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -m unrelated)
view "[$ok]" MERGEABLE "$unrelated"; expect "ci: a head that is not ours" 1 "not the approved" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$sha" dev; expect "ci: retargeted" 1 "now targets dev" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$sha" dev; expect "merge refuses a retargeted PR" 1 "targets dev" merge-pr.sh "${C[@]}"
view "[$ok]"; expect "merge refuses a moved head" 1 "moved past" merge-pr.sh PLAYBOOK_INPUT_PR_NUMBER=7 PLAYBOOK_INPUT_HEAD_SHA=deadbeef $B
view "[$ok]" MERGEABLE "$sha" dev; jq '.state = "MERGED"' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
expect "merge does not report an already merged PR of another base" 1 "not the approved main" merge-pr.sh "${C[@]}"
view "[$ok]"
# gh pr merge retargets the PR as it merges: the base is checked again afterwards.
touch "$FAKE/merge-retargets"
expect "merge notices a PR merged into another base" 1 "merged into dev" merge-pr.sh "${C[@]}"
rm -f "$FAKE/merge-retargets"
view "[$ok]"
expect "merge ok" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}"
expect "merge rerun" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}"
check "merge pinned to the head" 'grep -q -- "--match-head-commit $sha" "$FAKE/log"'

echo "## live-test"
git tag -a annot -m a origin/main && git push -q origin annot
reset_p() { jq -n --arg r "$T/origin.git" '[{id: "x-dev", remote: $r, commit: "old", status: "running", enabled: true}]' >"$FAKE/plugins.json"; }
I=PLAYBOOK_INPUT_PLUGIN_ID=x-dev
reset_p
expect "resolve a branch" 0 "$sha" resolve-ref.sh PLAYBOOK_INPUT_REF=feat/x
expect "resolve an annotated tag to its commit" 0 "$(git rev-parse origin/main)" resolve-ref.sh PLAYBOOK_INPUT_REF=annot
expect "resolve refuses an unknown ref" 1 "no branch or tag" resolve-ref.sh PLAYBOOK_INPUT_REF=nope
expect "resolve refuses a commit id origin does not have" 1 "does not have the commit" resolve-ref.sh PLAYBOOK_INPUT_REF=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
expect "install refuses a commit id origin does not have" 1 "does not have the commit" install-plugin.sh PLAYBOOK_INPUT_REF=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa $I
# A branch that moved on origin after this clone last fetched: the commit it names is not local yet.
git clone -q "$T/origin.git" "$T/racer"
git -C "$T/racer" -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m "newer"
git -C "$T/racer" push -q origin HEAD:refs/heads/race-a HEAD:refs/heads/race-b
rsha=$(git -C "$T/racer" rev-parse HEAD)
check "the raced commit is not local yet" '! git cat-file -e "$rsha^{commit}" 2>/dev/null'
expect "resolve fetches a commit that its branch moved to" 0 "$rsha" resolve-ref.sh PLAYBOOK_INPUT_REF=race-a
check "the resolved commit exists locally" 'git cat-file -e "$rsha^{commit}"'
git update-ref -d refs/remotes/origin/race-b; git update-ref -d refs/remotes/origin/race-a; git gc -q --prune=now 2>/dev/null
expect "resolve gets a full commit id that is only on origin" 0 "$rsha" resolve-ref.sh PLAYBOOK_INPUT_REF="$rsha"
check "that commit exists locally too" 'git cat-file -e "$rsha^{commit}"'
echo "# edit" >>playbooks/scripts/lib.sh
expect "resolve refuses changed scripts" 1 "differ from origin/main" resolve-ref.sh PLAYBOOK_INPUT_REF=feat/x
expect "install refuses changed scripts" 1 "differ from origin/main" install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I
git checkout -q -- playbooks/scripts/lib.sh
expect "install refuses a non -dev id" 1 "ending in -dev" install-plugin.sh PLAYBOOK_INPUT_REF="$sha" PLAYBOOK_INPUT_PLUGIN_ID=x
expect "install pins a commit" 0 '"previous_commit":"old"' install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I
check "install gave paseo the commit" 'grep -q -- "--ref $sha" "$FAKE/log" && ! grep -q -- "--ref feat/x" "$FAKE/log"'
check "the plugin now runs that commit" '[ "$(jq -r ".[0].commit" "$FAKE/plugins.json")" = "$sha" ]'
expect "restore refuses when someone changed the plugin" 1 "someone changed it" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT=0000000000000000000000000000000000000000 $I
expect "restore ok when the plugin is as left" 0 "$(git rev-parse origin/main)" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
updates=$(grep -c "paseo plugin update" "$FAKE/log")
expect "restore rerun after a restart succeeds when the plugin already runs the target" 0 "unknown (already at target)" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
check "that rerun did not call paseo plugin update" '[ "$(grep -c "paseo plugin update" "$FAKE/log")" = "$updates" ]'
expect "install of the commit that already runs is idempotent too" 0 "already runs" install-plugin.sh PLAYBOOK_INPUT_REF=main $I
echo '[]' >"$FAKE/plugins.json"
check "restore gave paseo the commit, not the branch name" '! grep -q -- "--ref main" "$FAKE/log" && grep -q -- "--ref $(git rev-parse origin/main)" "$FAKE/log"'
echo "fatal: unable to access 'https://oauth2:p1ugt0k@host.example/r.git/'" >"$FAKE/paseo_noise"; touch "$FAKE/paseo_fail"
expect "install shows paseo's failure" 1 "paseo plugin install failed" install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I
check "install hid the credential paseo printed" 'grep -q "unable to access" "$FAKE/err" && ! grep -q p1ugt0k "$FAKE/err"'
rm "$FAKE/paseo_noise" "$FAKE/paseo_fail"
expect "first install reports previous as none" 0 '"previous_commit":"none"' install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I
jq '.[0].remote = "https://github.com/other/thing.git"' "$FAKE/plugins.json" >"$FAKE/p" && mv "$FAKE/p" "$FAKE/plugins.json"
expect "install refuses another remote" 1 "not touching" install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I

echo "## release"
# A sort that orders names in reverse unless LC_ALL=C is set, like a UTF-8 locale that ignores punctuation.
mkdir -p "$T/sortshim"
printf '#!/bin/sh\nif [ "${LC_ALL:-}" = C ]; then exec %s "$@"; else exec %s -r "$@"; fi\n' "$(command -v sort)" "$(command -v sort)" >"$T/sortshim/sort"
chmod +x "$T/sortshim/sort"
git switch -q main && git reset -q --hard origin/main && git clean -fdq
# release.mjs wants a GitHub origin URL: a wrapper reports one and leaves every other git call alone.
realgit=$(command -v git)
mkdir -p "$T/gitbin"
printf '#!/usr/bin/env bash\nif [ "$*" = "remote get-url origin" ]; then echo https://github.com/o/r.git; else exec %s "$@"; fi\n' "$realgit" >"$T/gitbin/git"
chmod +x "$T/gitbin/git"
export PATH=$T/gitbin:$PATH
echo '[]' >"$FAKE/releases.json"
echo x >dirty; expect "preflight: dirty tree" 1 "not clean" release-preflight.sh; rm dirty
expect "preflight: empty values become none" 0 '"unreleased":"none","last_tag":"none"' release-preflight.sh
command git tag v0.9.0 && command git push -q origin v0.9.0
expect "preflight: a tag without a release is skipped and reported" 0 'no published release, skipped: v0.9.0' release-preflight.sh
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false}]' >"$FAKE/releases.json"
for t in v0.9.1 v0.9.2 v0.9.3; do command git tag "$t" && command git push -q origin "$t"; done
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false},{"tagName":"v0.9.2","isDraft":true,"isPrerelease":false},{"tagName":"v0.9.3","isDraft":false,"isPrerelease":true}]' >"$FAKE/releases.json"
expect "preflight: newer drafts, prereleases and tags without a release are skipped" 0 '"last_tag":"v0.9.0"' release-preflight.sh
check "preflight lists each skipped tag" 'for t in v0.9.1 v0.9.2 v0.9.3; do jq -r .outputs.tag_warning <<<"$last" | grep -q "$t" || exit 1; done'
echo "HTTP 500 boom" >"$FAKE/release_error"
expect "preflight dies on a gh error that is not 'release not found'" 1 "could not look up the release" release-preflight.sh
rm "$FAKE/release_error"
for t in v0.9.1 v0.9.2 v0.9.3; do command git tag -d "$t" >/dev/null && command git push -q origin ":refs/tags/$t"; done
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false}]' >"$FAKE/releases.json"
expect "preflight: the last published tag" 0 '"last_tag":"v0.9.0"' release-preflight.sh
awk '{print} /^## \[Unreleased\]$/ {print ""; print "- Test entry."}' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md; command git commit -qam notes; command git push -q origin main
expect "preflight: reports main's commit" 0 "\"main_sha\":\"$(command git rev-parse HEAD)\"" release-preflight.sh
main_sha=$(command git rev-parse HEAD)

# A very long Unreleased section and many skipped tags: the result line must stay short enough.
git clone -q "$T/origin.git" "$T/big-origin.git" --bare
git clone -q "$T/big-origin.git" "$T/big" && pushd "$T/big" >/dev/null || exit 1
for n in $(seq 1 30); do command git tag "v0.8.$n"; done
command git push -q origin --tags
awk '{print} /^## \[Unreleased\]$/ {print ""; for (i = 1; i <= 120; i++) print "- Entry " i " with \"quotes\" and a back\\slash to make the JSON escaping grow, and enough words to fill the line well past any sensible limit."}' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md
command git commit -qam "long notes" && command git push -q origin main
expect "preflight with a huge Unreleased section stays under the limit" 0 '"main_sha"' release-preflight.sh
check "the huge preflight survives the plugin keeping 4000 characters" 'survives unreleased last_tag main_sha tag_warning'
check "unreleased is clipped" '[ "$(jq -r ".outputs.unreleased | length" <<<"$last")" -le 1550 ] && jq -r .outputs.unreleased <<<"$last" | grep -q "more characters omitted"'
check "the warning is clipped" '[ "$(jq -r ".outputs.tag_warning | length" <<<"$last")" -le 350 ]'
popd >/dev/null || exit 1
cd "$T/repo" || exit 1
echo '[]' >"$FAKE/prs.json"
expect "prepare refuses when main moved since the audit" 1 "main moved since the audit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA=0000000000000000000000000000000000000000
expect "prepare" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
ver=$(jq -r .outputs.version <<<"$last")
check "prepare returned to main" '[ "$(command git branch --show-current)" = main ]'
expect "prepare rerun adopts the PR a restart left" 0 "adopted the release pull request" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
expect "prepare adopts the PR whatever order the locale sorts file names in" 0 "adopted" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha" PATH="$T/sortshim:$PATH"
check "adopt reports the same version" '[ "$(jq -r .outputs.version <<<"$last")" = "$ver" ]'
command git switch -q "release/v$ver"
expect "prepare rerun from the release branch returns to main" 0 "adopted" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "adopt switched back to main" '[ "$(command git branch --show-current)" = main ]'
expect "prepare refuses an open release PR for another version than the bump gives" 1 "gives release/v" release-prepare.sh PLAYBOOK_INPUT_BUMP=minor PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
orig=$(command git rev-parse "release/v$ver")
setpr() { jq --arg s "$1" '.[0].headRefOid = $s' "$FAKE/prs.json" >"$FAKE/p" && mv "$FAKE/p" "$FAKE/prs.json"; }
command git switch -q "release/v$ver"
echo extra >>README.md && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"
expect "prepare refuses an open release PR that changes another file" 1 "files other than" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git reset -q --hard "$orig"; echo more >extra2.txt && command git add -A && command git commit -q -m "second commit" && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"
expect "prepare refuses an open release PR with an extra commit" 1 "not a single commit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git reset -q --hard "$orig"; jq '.version = "9.9.9"' package.json >package.new && mv package.new package.json && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"
expect "prepare refuses an open release PR whose package.json has another version" 1 "not $ver" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "a refused PR was left alone" '[ "$(command git branch --show-current)" = "release/v$ver" ]'
command git reset -q --hard "$orig" && command git push -q -f origin "release/v$ver"; setpr "$orig"
command git switch -q main
# A pushed branch whose pull request was never opened.
echo '[]' >"$FAKE/prs.json"; : >"$FAKE/log"
expect "prepare opens the missing pull request for a pushed release branch" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that PR is titled and described by the changelog" 'grep -q "gh pr create .*--title Release $ver" "$FAKE/log" && grep -q "After merge: npm run release:tag -- $ver" "$FAKE/log" && grep -q "Test entry" "$FAKE/log"'
check "the opened PR is for the branch tip" '[ "$(jq -r .outputs.head_sha <<<"$last")" = "$orig" ]'
command git switch -q "release/v$ver" && echo extra >>README.md && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"
echo '[]' >"$FAKE/prs.json"
expect "prepare refuses a pushed release branch that is not the release" 1 "git push origin --delete" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git reset -q --hard "$orig" && command git push -q -f origin "release/v$ver" && command git switch -q main
command git commit -q --allow-empty -m "local only"
expect "prepare refuses when local main differs from the audited commit" 1 "main moved since the audit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git reset -q --hard "$main_sha"
# origin/main moves while prepare runs: the pre-push hook of the clone stands in for another user pushing.
command git clone -q "$T/origin.git" "$T/mover"
command git push -q origin --delete "release/v$ver" && command git branch -q -D "release/v$ver"; echo '[]' >"$FAKE/prs.json"
printf '#!/bin/sh\nif [ -f "%s/move-main" ]; then rm "%s/move-main"; cd "%s" && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m moved && git push -q origin main; fi\n' "$FAKE" "$FAKE" "$T/mover" >.git/hooks/pre-push
chmod +x .git/hooks/pre-push; touch "$FAKE/move-main"
expect "prepare fails loudly when main moved while it ran" 1 "main moved while prepare ran" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that failure says how to undo" 'grep -q "git push origin --delete release/v$ver" "$FAKE/err"'
rm .git/hooks/pre-push
command git push -q origin --delete "release/v$ver"; command git branch -q -D "release/v$ver"; command git push -q -f origin "$main_sha:main"; command git fetch -q origin; echo '[]' >"$FAKE/prs.json"
expect "prepare again from the audited main" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git merge -q --no-ff -m merge "release/v$ver" && command git push -q origin main
jq -n --arg o "$(command git rev-parse HEAD)" '[{number: 7, state: "MERGED", headRefName: "release/v'"$ver"'", headRepositoryOwner: {login: "o"}, isCrossRepository: false, mergeCommit: {oid: $o}}]' >"$FAKE/merged.json"
expect "tag" 0 "release.yml" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver"
V=PLAYBOOK_INPUT_VERSION=$ver
echo '[]' >"$FAKE/runs.json"; expect "wait-release: no run yet" 75 "no Release run" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","status":"in_progress","conclusion":"","url":"U"}]' >"$FAKE/runs.json"; expect "wait-release: running" 75 "in_progress" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","status":"completed","conclusion":"failure","url":"U"}]' >"$FAKE/runs.json"; expect "wait-release: failed" 1 "did not succeed" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","status":"completed","conclusion":"success","url":"U"}]' >"$FAKE/runs.json"; echo '{"url":"R","isDraft":false,"isPrerelease":false}' >"$FAKE/release.json"
expect "wait-release: released" 0 '"release_url":"R"' wait-release.sh $V

echo "passed $pass failed $fail"
[ "$fail" = 0 ]
