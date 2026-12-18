# shellcheck shell=bash
# Shared by the script steps. Sourced, never run.
# A script's result is the JSON object on its last stdout line.
set -euo pipefail

# A local "replace" ref swaps one object for another in every git command, so it could hide a commit
# from a scan or put other code behind an approved SHA. Ignore them in everything these scripts run.
export GIT_NO_REPLACE_OBJECTS=1
# Old-style grafts rewrite history the same way; point git at an empty graft file.
export GIT_GRAFT_FILE=/dev/null

# Hides credentials in URLs (https://token@host) before text reaches the run history.
redact() { sed -u -E 's#((https?|ssh)://)[^/@[:space:]]+@#\1***@#gI'; }

# Everything any command writes to stderr (git fetch, gh, paseo ...) goes through redact, so a
# credential in a URL never reaches the run history. Stdout, which carries the result JSON, is untouched.
exec 2> >(redact >&2)

# run_redacted COMMAND...: runs a command with its stdout and stderr (credentials in URLs hidden)
# on stderr, where the run history keeps them. Its exit status is the command's.
run_redacted() { "$@" 2>&1 | redact >&2; }

# _bytecut MAX TEXT: the first MAX bytes of TEXT (LC_ALL=C), shortened to end on a character boundary.
# Bytes, not characters: the plugin counts UTF-16 units, which are never more than the bytes.
_bytecut() {
  local LC_ALL=C max=$1 text=$2 cut i b
  if [ "${#text}" -le "$max" ]; then printf '%s' "$text"; return 0; fi
  cut=${text:0:max}
  # Drop an incomplete multi-byte sequence at the end (look back over at most 3 bytes).
  for i in 1 2 3; do
    [ "${#cut}" -ge "$i" ] || break
    b=$(printf '%d' "'${cut:${#cut}-i:1}")
    [ "$b" -lt 0 ] && b=$((b + 256))
    if [ "$b" -ge 192 ]; then
      # A lead byte: complete only if its whole sequence is present.
      local need=2
      [ "$b" -ge 224 ] && need=3
      [ "$b" -ge 240 ] && need=4
      [ "$i" -ge "$need" ] || cut=${cut:0:${#cut}-i}
      break
    elif [ "$b" -lt 128 ]; then
      break
    fi
  done
  printf '%s' "$cut"
}

# clip MAX TEXT: credentials in TEXT are hidden first, then TEXT is cut to MAX BYTES (on a character
# boundary) and, when cut, a newline and "... (N more bytes omitted)" follow. Pass raw text: never
# cut text before it gets here (a cut between a credential and its @host would hide nothing).
clip() {
  local max=$1 text total
  text=$(printf '%s' "$2" | redact)
  total=$(printf '%s' "$text" | LC_ALL=C wc -c | tr -d ' ')
  if [ "$total" -le "$max" ]; then
    printf '%s' "$text"
  else
    local head
    head=$(_bytecut "$max" "$text")
    printf '%s\n... (%d more bytes omitted)' "$head" "$((total - $(printf '%s' "$head" | LC_ALL=C wc -c | tr -d ' ')))"
  fi
}

# _final_line OUTCOME SUMMARY OUTPUTS-JSON: the result line exactly as emit prints it (credentials in
# string values hidden, an empty outcome left out).
_final_line() {
  jq -cn --arg outcome "$1" --arg summary "$2" --argjson outputs "$3" \
    '{summary: $summary, outputs: ($outputs | walk(if type == "string" then gsub("(?<scheme>(https?|ssh)://)[^/@\\s]+@"; "\(.scheme)***@"; "i") else . end))}
     + (if $outcome == "" then {} else {outcome: $outcome} end)'
}

# fit_line SUMMARY OUTPUTS-JSON: succeeds when emit would print that result line without dying, that is
# when the line, serialized the way emit does it (JSON escaping can nearly double names with quotes or
# backslashes), stays under 3400 bytes with the whole SUMMARY. Never exits. A script that builds
# budget-limited outputs calls this in its shrink loop BEFORE emit, and emit only dies as a last resort.
fit_line() {
  local line _empty_outputs='{}'
  line=$(_final_line "" "$(printf '%s' "$1" | redact)" "${2:-$_empty_outputs}") || return 1
  [ "$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')" -lt 3400 ]
}

# emit <outcome|""> <summary> [outputs-json]: an empty outcome means the step's first one.
# Declared outputs must be non-empty strings: use "none" for an empty value.
# The final line is guaranteed under 3400 bytes (the plugin keeps the last 4000 UTF-16 units of stdout):
# the summary is shortened when needed; outputs that are too long on their own are an error (use
# fit_line first and shrink the budgets, so this never happens).
emit() {
  local outputs=${3:-} summary line size room
  [ -n "$outputs" ] || outputs='{}'
  summary=$(printf '%s' "$2" | redact)
  line=$(_final_line "$1" "" "$outputs")
  size=$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')
  [ "$size" -lt 3400 ] || die "the declared outputs alone are $size bytes; the result line must stay under 3400"
  line=$(_final_line "$1" "$summary" "$outputs")
  size=$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')
  if [ "$size" -ge 3400 ]; then
    room=$(printf '%s' "$summary" | LC_ALL=C wc -c | tr -d ' ')
    while [ "$size" -ge 3400 ]; do
      room=$((room - 100 - (size - 3400)))
      [ "$room" -gt 0 ] || room=0
      line=$(_final_line "$1" "$(_bytecut "$room" "$summary")... (shortened)" "$outputs")
      size=$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')
      [ "$room" -gt 0 ] || break
    done
  fi
  printf '%s\n' "$line"
}

die() {
  local message
  message=$(printf '%s' "$1" | redact)
  printf '%s\n' "$message" >&2
  # The JSON line stays well under the limit (a quote or control character can double in size).
  jq -cn --arg summary "$(_bytecut 1500 "$message")" '{summary: $summary}'
  exit 1
}

# "Not yet": the plugin runs the check again after script.poll.
not_yet() {
  printf '%s\n' "$1"
  exit 75
}

# "none" for an empty value, so a declared output is never empty.
or_none() { if [ -n "$1" ]; then printf '%s' "$1"; else printf none; fi; }

require_clean_tree() {
  local dirty
  dirty=$(git status --porcelain) || die "git status failed"
  [ -z "$dirty" ] || die "working tree is not clean:
$dirty"
}

# Sets BRANCH to the current branch; never the base, main or dev.
feature_branch() {
  BRANCH=$(git branch --show-current)
  [ -n "$BRANCH" ] || die "detached HEAD: check out a feature branch first"
  case "$BRANCH" in
    "$1" | main | dev) die "on $BRANCH: ship from a feature branch" ;;
  esac
}

# The tree a commit of everything not ignored would have. Uses a throwaway index.
worktree_tree() {
  local dir index
  dir=$(mktemp -d)
  index=$(git rev-parse --git-path index)
  cp "$index" "$dir/index"
  GIT_INDEX_FILE="$dir/index" git add -A
  GIT_INDEX_FILE="$dir/index" git write-tree
  rm -rf "$dir"
}

# File names that look like secrets (reads names on stdin, prints the matches).
secret_names() {
  grep -E '(^|/)(\.env(\.[^/]*)?|credentials\.json|settings\.local\.json|id_rsa|id_ed25519)$|\.(pem|key|p12)$' |
    grep -vE '(^|/)\.env\.(example|sample)$' || true
}

# Scripts run with the daemon's credentials. Refuse to run them from a checkout where the
# playbooks, paseo.json, package.json, package-lock.json or tests/ differ from origin/<base>,
# unless the run was started with allow_script_changes=yes. This catches edits by a branch, a
# fixer agent or a mistake; it cannot stop a script that is itself malicious, which would skip
# this check.
# MODE strict (default) compares with the TIP of origin/BASE: use it for every step that runs branch
# code before anything is approved, so code main has since withdrawn cannot run. MODE fork compares
# with the merge-base of HEAD and origin/BASE, so only what this checkout changed counts: use it for
# steps that wait on long human or CI time while main moves on.
# Fetch the base into its remote-tracking ref by full name, without tags: a local tag called
# "origin/<base>" must never stand in for the branch in a later rev-list, merge-base or log.
FETCHED_BASE=
FETCHED_BASE_SHA=
fetch_base() {
  local base=$1
  # One fetch per run: the guard and the step that follows must look at the same base tip.
  [ "$FETCHED_BASE" != "$base" ] || return 0
  [[ $base =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable base: $base"
  git fetch --quiet --no-tags origin "+refs/heads/$base:refs/remotes/origin/$base" || die "could not fetch origin/$base"
  # Record the verified commit id: later checks use it, not the tracking ref another process may move.
  FETCHED_BASE_SHA=$(git rev-parse --verify --quiet "refs/remotes/origin/$base^{commit}") || die "origin/$base is not a commit after the fetch"
  FETCHED_BASE=$base
}

# Fails closed unless every tracked and untracked (ignored too) file under the paths is what the index
# says: no file git was told to assume unchanged or to skip, and no file that is not tracked.
# Usage: paths_plain <what> <path>...
index_flags_clean() {
  local what=$1 flagged
  shift
  flagged=$(git ls-files -v -- "$@") || die "could not list the files under $*"
  local rc=0
  flagged=$(grep -E '^[a-zS] ' <<<"$flagged") || rc=$?
  [ "$rc" -le 1 ] || die "could not scan the file list under $*"
  [ -z "$flagged" ] || die "$what: git is told to assume some files unchanged or skip them, so their content cannot be trusted:
$(clip 800 "$flagged")"
}

paths_plain() {
  local what=$1 others
  index_flags_clean "$@"
  shift
  others=$(git ls-files --others -- "$@") || die "could not list the untracked files under $*"
  [ -z "$others" ] || die "$what: untracked or ignored files differ from the approved commit:
$(clip 800 "$others")"
}

scripts_unchanged() {
  local base=${1:-main} mode=${2:-strict} changed untracked ref
  case "$mode" in strict | fork) ;; *) die "unknown scripts_unchanged mode: $mode" ;; esac
  local -a paths=(playbooks paseo.json package.json package-lock.json tests)
  # The base is checked even when the guard is skipped: callers pass it on to git fetch.
  [[ $base =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable base: $base"
  [ "${PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES:-no}" != yes ] || return 0
  fetch_base "$base"
  if [ "$mode" = fork ]; then
    # What matters is what THIS checkout changed since it left the base, not whether the base has
    # moved on meanwhile: a release run waits half an hour while other work lands on main.
    ref=$(git merge-base HEAD "$FETCHED_BASE_SHA") || die "no common history with origin/$base"
  else
    ref=$FETCHED_BASE_SHA
  fi
  index_flags_clean "refusing to run: the guard cannot trust files git is told to assume unchanged" "${paths[@]}"
  changed=$(git diff --name-only "$ref" -- "${paths[@]}") || die "could not compare with origin/$base"
  untracked=$(git ls-files --others --exclude-standard -- "${paths[@]}") || die "could not list untracked files"
  changed=$(printf '%s\n%s\n' "$changed" "$untracked" | LC_ALL=C sort -u | sed '/^$/d')
  [ -z "$changed" ] || die "refusing to run: these files differ from origin/$base ($mode comparison), and scripts run with the Paseo daemon's credentials:
$changed
Review them, then start the run again with allow_script_changes=yes, or update the branch."
}


_lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# _url_repo URL: prints owner/repo of a GitHub URL, the same URLs scripts/lib/release-core.mjs parseRepo
# accepts: https://[userinfo@]github.com[:443]/o/r[.git][/], ssh://[user@]github.com[:port]/o/r[.git][/]
# or git@github.com:o/r[.git][/]. The host is matched without regard to case; the userinfo is
# never printed. Fails, printing nothing, for anything else. tests/playbook-scripts.test.mjs checks
# that both parsers agree on one list of URLs.
_url_repo() {
  local url=$1 owner repo restore
  url=${url#"${url%%[![:space:]]*}"}
  url=${url%"${url##*[![:space:]]}"}
  restore=$(shopt -p nocasematch) || true
  shopt -s nocasematch
  if [[ $url =~ ^(https://([^/@[:space:]?#]*@)?github\.com(:443)?/|ssh://([^/@[:space:]?#]+@)?github\.com(:[0-9]+)?/|git@github\.com:)([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)/?$ ]]; then
    owner=${BASH_REMATCH[6]} repo=${BASH_REMATCH[7]}
    eval "$restore"
  else
    eval "$restore"
    return 1
  fi
  # The .git suffix is case-insensitive like in parseRepo; a repository named just ".git" stays.
  if [ "${#repo}" -gt 4 ] && [ "$(_lower "${repo: -4}")" = .git ]; then repo=${repo:0:${#repo}-4}; fi
  printf '%s/%s' "$owner" "$repo"
}

# Sets REPO to owner/repo of the origin remote. Every gh call passes --repo "$REPO", so gh never
# picks another repository from the daemon environment (GH_REPO). A GH_REPO naming another repository
# is refused (owner/repo compare without regard to case). Fetch and push URLs may differ: every push
# URL must name the same repository as the fetch URL. No message ever prints a URL (it may hold credentials).
# shellcheck disable=SC2034  # REPO is read by the scripts that source this file
origin_repo() {
  local url pushes push found
  url=$(git remote get-url origin) || die "no origin remote"
  REPO=$(_url_repo "$url") || die "cannot read owner/repo from the origin URL (expected https://github.com/o/r or git@github.com:o/r)"
  pushes=$(git remote get-url --push --all origin) || die "could not read the push URLs of origin"
  found=0
  while IFS= read -r push; do
    [ -n "$push" ] || continue
    found=1
    push=$(_url_repo "$push") || die "a push URL of origin is not a GitHub URL this tooling can read: refusing to act"
    [ "$(_lower "$push")" = "$(_lower "$REPO")" ] || die "origin fetches $REPO but pushes to another repository: refusing to act"
  done <<<"$pushes"
  [ "$found" = 1 ] || die "origin has no push URL"
  if [ -n "${GH_REPO:-}" ] && [ "$(_lower "$GH_REPO")" != "$(_lower "$REPO")" ]; then
    die "GH_REPO is $GH_REPO but origin is $REPO: refusing to act on another repository"
  fi
}

# _origin_ref NAME: asks origin what branch or tag NAME is. Sets _REF_KIND (none, branch or tag) and
# _REF_COMMIT (the commit; an annotated tag is peeled). Dies when NAME is both a branch and a tag.
_origin_ref() {
  local name=$1 found
  found=$(git ls-remote origin "refs/heads/$name" "refs/tags/$name" "refs/tags/$name^{}") || die "ls-remote failed"
  _REF_KIND=none _REF_COMMIT=""
  [ -n "$found" ] || return 0
  if grep -q $'\trefs/heads/' <<<"$found" && grep -q $'\trefs/tags/' <<<"$found"; then
    die "'$name' is both a branch and a tag on origin"
  fi
  grep -q $'\trefs/tags/' <<<"$found" && _REF_KIND=tag || _REF_KIND=branch
  # An annotated tag lists the tag object and, with ^{}, the commit.
  _REF_COMMIT=$(awk '/\^\{\}$/ {peeled=$1} NR==1 {first=$1} END {print peeled ? peeled : first}' <<<"$found")
}

# _fetch_tag NAME COMMIT: fetches the tag NAME (no ref is named after the tag, so a tag deleted on
# origin and made again, or a tag build next to build/next, never collides with an old one) and
# keeps its commit reachable under a private ref named after the COMMIT. Dies when the tag moved.
_fetch_tag() {
  local name=$1 commit=$2
  git fetch --quiet --no-tags origin "refs/tags/$name" || die "could not fetch tag $name"
  [ "$(git rev-parse --verify --quiet "FETCH_HEAD^{commit}")" = "$commit" ] || die "tag $name moved while it was being fetched"
  git update-ref "refs/paseo-resolve/$commit" "$commit" || die "could not keep $commit"
}

# Sets RESOLVED to the commit a branch, tag or full commit names on origin, and makes sure the
# commit exists here: a commit that is not local is fetched by its id, and the step dies when
# origin cannot give it (a made-up 40-character id, or a branch deleted since).
# A tag is accepted even when no branch holds its commit. A raw commit id must be contained in a
# branch of origin, EXCEPT when REQUESTED (the second argument: what the person originally asked for,
# after an earlier step pinned it to this id) is a tag on origin that still points at exactly this
# commit. Resolving the requested ref and installing the result thus follow one rule.
# shellcheck disable=SC2034  # RESOLVED is read by the scripts that source this file
resolve_ref() {
  local ref=$1 requested=${2:-}
  [[ $ref =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable ref: $ref"
  if [[ $ref =~ ^[0-9a-f]{40}$ ]]; then
    RESOLVED=$ref
    if [ -n "$requested" ] && [[ $requested =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] && ! [[ $requested =~ ^[0-9a-f]{40}$ ]]; then
      _origin_ref "$requested"
      if [ "$_REF_KIND" = tag ] && [ "$_REF_COMMIT" = "$RESOLVED" ]; then
        _fetch_tag "$requested" "$RESOLVED"
        return 0
      fi
    fi
  else
    _origin_ref "$ref"
    [ "$_REF_KIND" != none ] || die "origin has no branch or tag '$ref' (push it first)"
    RESOLVED=$_REF_COMMIT
    if [ "$_REF_KIND" = tag ]; then
      # The ref advertised is a tag: fetch exactly that tag and accept its commit; no branch has to
      # contain it (the branch may be deleted).
      _fetch_tag "$ref" "$RESOLVED"
      return 0
    fi
  fi
  if ! git cat-file -e "$RESOLVED^{commit}" 2>/dev/null; then
    git fetch --quiet --no-tags origin "$RESOLVED" 2>/dev/null || true
    git cat-file -e "$RESOLVED^{commit}" 2>/dev/null || die "origin does not have the commit $RESOLVED for '$ref' (not fetched)"
  fi
  # A commit that exists here may exist only here (made in the workspace, never pushed): it must be
  # reachable from a branch on origin (--prune: a branch deleted on origin must not count).
  git fetch --quiet --no-tags --prune origin '+refs/heads/*:refs/remotes/origin/*' || die "fetch failed"
  [ -n "$(git for-each-ref --count=1 --contains "$RESOLVED" refs/remotes/origin)" ] ||
    die "$RESOLVED ('$ref') is not on origin, push it first"
}
