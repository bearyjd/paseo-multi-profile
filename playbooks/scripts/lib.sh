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

# emit <outcome|""> <summary> [outputs-json]: an empty outcome means the step's first one.
# Declared outputs must be non-empty strings: use "none" for an empty value.
emit() {
  local outputs=${3:-} summary
  [ -n "$outputs" ] || outputs='{}'
  summary=$(printf '%s' "$2" | redact)
  # Every string in the outputs gets the same treatment as the summary (the JSON text itself is
  # not run through sed, which could cut across two strings).
  jq -cn --arg outcome "$1" --arg summary "$summary" --argjson outputs "$outputs" \
    '{summary: $summary, outputs: ($outputs | walk(if type == "string" then gsub("(?<scheme>https?://)[^/@\\s]+@"; "\(.scheme)***@") else . end))}
     + (if $outcome == "" then {} else {outcome: $outcome} end)'
}

die() {
  local message
  message=$(printf '%s' "$1" | redact)
  printf '%s\n' "$message" >&2
  jq -cn --arg summary "$message" '{summary: $summary}'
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
scripts_unchanged() {
  local base=${1:-main} changed untracked fork
  local -a paths=(playbooks paseo.json package.json package-lock.json tests)
  # The base is checked even when the guard is skipped: callers pass it on to git fetch.
  [[ $base =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable base: $base"
  [ "${PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES:-no}" != yes ] || return 0
  git fetch --quiet origin "+refs/heads/$base:refs/remotes/origin/$base" || die "could not fetch origin/$base"
  git rev-parse --verify --quiet "refs/remotes/origin/$base^{commit}" >/dev/null || die "origin/$base is not a commit after the fetch"
  # What matters is what THIS checkout changed since it left the base (commits of the branch,
  # uncommitted and untracked files), not whether the base has moved on meanwhile: a release run
  # sits on the audited main for half an hour while other work lands on main.
  fork=$(git merge-base HEAD "refs/remotes/origin/$base") || die "no common history with origin/$base"
  changed=$(git diff --name-only "$fork" -- "${paths[@]}") || die "could not compare with origin/$base"
  untracked=$(git ls-files --others --exclude-standard -- "${paths[@]}") || die "could not list untracked files"
  changed=$(printf '%s\n%s\n' "$changed" "$untracked" | LC_ALL=C sort -u | sed '/^$/d')
  [ -z "$changed" ] || die "refusing to run: these files differ from origin/$base (as it was where this checkout left it), and scripts run with the Paseo daemon's credentials:
$changed
Review them, then start the run again with allow_script_changes=yes, or update the branch."
}

# clip MAX TEXT: TEXT unchanged if at most MAX characters, else the first MAX characters,
# a newline and "... (N more characters omitted)".
clip() {
  local max=$1 text=$2
  if [ "${#text}" -le "$max" ]; then
    printf '%s' "$text"
  else
    printf '%s\n... (%d more characters omitted)' "${text:0:max}" "$((${#text} - max))"
  fi
}

# Sets RESOLVED to the commit a branch, tag or full commit names on origin, and makes sure the
# commit exists here: a commit that is not local is fetched by its id, and the step dies when
# origin cannot give it (a made-up 40-character id, or a branch deleted since).
# shellcheck disable=SC2034  # RESOLVED is read by the scripts that source this file
resolve_ref() {
  local ref=$1 found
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
    RESOLVED=$(awk '/\^\{\}$/ {peeled=$1} NR==1 {first=$1} END {print peeled ? peeled : first}' <<<"$found")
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
