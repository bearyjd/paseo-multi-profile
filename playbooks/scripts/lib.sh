# shellcheck shell=bash
# Shared by the script steps. Sourced, never run.
# A script's result is the JSON object on its last stdout line.
set -euo pipefail

# Hides credentials in URLs (https://token@host) before text reaches the run history.
redact() { sed -u -E 's#(https?://)[^/@[:space:]]+@#\1***@#g'; }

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

# emit <outcome|""> <summary> [outputs-json]: an empty outcome means the step's first one.
# Declared outputs must be non-empty strings: use "none" for an empty value.
# The final line is guaranteed under 3400 bytes (the plugin keeps the last 4000 UTF-16 units of stdout):
# the summary is shortened when needed; outputs that are too long on their own are an error.
emit() {
  local outputs=${3:-} summary line size room
  [ -n "$outputs" ] || outputs='{}'
  summary=$(printf '%s' "$2" | redact)
  _emit_line() {
    jq -cn --arg outcome "$1" --arg summary "$2" --argjson outputs "$3" \
      '{summary: $summary, outputs: ($outputs | walk(if type == "string" then gsub("(?<scheme>https?://)[^/@\\s]+@"; "\(.scheme)***@") else . end))}
       + (if $outcome == "" then {} else {outcome: $outcome} end)'
  }
  line=$(_emit_line "$1" "" "$outputs")
  size=$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')
  [ "$size" -lt 3400 ] || die "the declared outputs alone are $size bytes; the result line must stay under 3400"
  line=$(_emit_line "$1" "$summary" "$outputs")
  size=$(printf '%s' "$line" | LC_ALL=C wc -c | tr -d ' ')
  if [ "$size" -ge 3400 ]; then
    room=$(printf '%s' "$summary" | LC_ALL=C wc -c | tr -d ' ')
    while [ "$size" -ge 3400 ]; do
      room=$((room - 100 - (size - 3400)))
      [ "$room" -gt 0 ] || room=0
      line=$(_emit_line "$1" "$(_bytecut "$room" "$summary")... (shortened)" "$outputs")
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
scripts_unchanged() {
  local base=${1:-main} mode=${2:-strict} changed untracked ref
  case "$mode" in strict | fork) ;; *) die "unknown scripts_unchanged mode: $mode" ;; esac
  local -a paths=(playbooks paseo.json package.json package-lock.json tests)
  # The base is checked even when the guard is skipped: callers pass it on to git fetch.
  [[ $base =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable base: $base"
  [ "${PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES:-no}" != yes ] || return 0
  git fetch --quiet origin "+refs/heads/$base:refs/remotes/origin/$base" || die "could not fetch origin/$base"
  git rev-parse --verify --quiet "refs/remotes/origin/$base^{commit}" >/dev/null || die "origin/$base is not a commit after the fetch"
  if [ "$mode" = fork ]; then
    # What matters is what THIS checkout changed since it left the base, not whether the base has
    # moved on meanwhile: a release run waits half an hour while other work lands on main.
    ref=$(git merge-base HEAD "refs/remotes/origin/$base") || die "no common history with origin/$base"
  else
    ref="refs/remotes/origin/$base"
  fi
  changed=$(git diff --name-only "$ref" -- "${paths[@]}") || die "could not compare with origin/$base"
  untracked=$(git ls-files --others --exclude-standard -- "${paths[@]}") || die "could not list untracked files"
  changed=$(printf '%s\n%s\n' "$changed" "$untracked" | LC_ALL=C sort -u | sed '/^$/d')
  [ -z "$changed" ] || die "refusing to run: these files differ from origin/$base ($mode comparison), and scripts run with the Paseo daemon's credentials:
$changed
Review them, then start the run again with allow_script_changes=yes, or update the branch."
}

# Sets REPO to owner/repo of the origin remote. Every gh call passes --repo "$REPO", so gh never
# picks another repository from the daemon environment (GH_REPO). A GH_REPO naming another repository is refused.
# shellcheck disable=SC2034  # REPO is read by the scripts that source this file
origin_repo() {
  local url path
  url=$(git remote get-url origin) || die "no origin remote"
  case "$url" in
    https://github.com/*) path=${url#https://github.com/} ;;
    git@github.com:*) path=${url#git@github.com:} ;;
    *) die "cannot read owner/repo from the origin URL (expected https://github.com/o/r or git@github.com:o/r)" ;;
  esac
  path=${path%/}
  path=${path%.git}
  [[ $path =~ ^[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9._-]+$ ]] || die "cannot read owner/repo from the origin URL"
  REPO=$path
  if [ -n "${GH_REPO:-}" ] && [ "$GH_REPO" != "$REPO" ]; then
    die "GH_REPO is $GH_REPO but origin is $REPO: refusing to act on another repository"
  fi
}

# Sets RESOLVED to the commit a branch, tag or full commit names on origin, and makes sure the
# commit exists here: a commit that is not local is fetched by its id, and the step dies when
# origin cannot give it (a made-up 40-character id, or a branch deleted since).
# shellcheck disable=SC2034  # RESOLVED is read by the scripts that source this file
resolve_ref() {
  local ref=$1 found from_tag=no
  [[ $ref =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable ref: $ref"
  if [[ $ref =~ ^[0-9a-f]{40}$ ]]; then
    RESOLVED=$ref
  else
    found=$(git ls-remote origin "refs/heads/$ref" "refs/tags/$ref" "refs/tags/$ref^{}") || die "ls-remote failed"
    [ -n "$found" ] || die "origin has no branch or tag '$ref' (push it first)"
    if grep -q $'\trefs/heads/' <<<"$found" && grep -q $'\trefs/tags/' <<<"$found"; then
      die "'$ref' is both a branch and a tag on origin"
    fi
    # An annotated tag lists the tag object and, with ^{}, the commit.
    grep -q $'\trefs/tags/' <<<"$found" && from_tag=yes
    RESOLVED=$(awk '/\^\{\}$/ {peeled=$1} NR==1 {first=$1} END {print peeled ? peeled : first}' <<<"$found")
  fi
  if [ "$from_tag" = yes ]; then
    # The ref advertised is a tag: fetch exactly that tag (into a private ref, never over a local tag)
    # and accept its commit; no branch has to contain it (the branch may be deleted).
    git fetch --quiet origin "+refs/tags/$ref:refs/paseo-resolve/tags/$ref" || die "could not fetch tag $ref"
    [ "$(git rev-parse --verify --quiet "refs/paseo-resolve/tags/$ref^{commit}")" = "$RESOLVED" ] ||
      die "tag $ref moved while it was being fetched"
    return 0
  fi
  if ! git cat-file -e "$RESOLVED^{commit}" 2>/dev/null; then
    git fetch --quiet origin "$RESOLVED" 2>/dev/null || true
    git cat-file -e "$RESOLVED^{commit}" 2>/dev/null || die "origin does not have the commit $RESOLVED for '$ref' (not fetched)"
  fi
  # A commit that exists here may exist only here (made in the workspace, never pushed): it must be
  # reachable from a branch on origin (--prune: a branch deleted on origin must not count).
  git fetch --quiet --prune origin '+refs/heads/*:refs/remotes/origin/*' || die "fetch failed"
  [ -n "$(git for-each-ref --count=1 --contains "$RESOLVED" refs/remotes/origin)" ] ||
    die "$RESOLVED ('$ref') is not on origin, push it first"
}
