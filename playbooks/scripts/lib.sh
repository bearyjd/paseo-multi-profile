# shellcheck shell=bash
# Shared by the script steps. Sourced, never run.
# A script's result is the JSON object on its last stdout line.
set -euo pipefail

# Hides credentials in URLs (https://token@host) before text reaches the run history.
redact() { sed -E 's#(https?://)[^/@[:space:]]+@#\1***@#g'; }

# emit <outcome|""> <summary> [outputs-json]: an empty outcome means the step's first one.
# Declared outputs must be non-empty strings: use "none" for an empty value.
emit() {
  local outputs=${3:-} summary
  [ -n "$outputs" ] || outputs='{}'
  summary=$(printf '%s' "$2" | redact)
  jq -cn --arg outcome "$1" --arg summary "$summary" --argjson outputs "$outputs" \
    '{summary: $summary, outputs: $outputs} + (if $outcome == "" then {} else {outcome: $outcome} end)'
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
# playbooks or paseo.json differ from origin/<base>, unless the run was started with
# allow_script_changes=yes. This catches edits by a branch, a fixer agent or a mistake; it
# cannot stop a script that is itself malicious, which would skip this check.
scripts_unchanged() {
  [ "${PLAYBOOK_INPUT_ALLOW_SCRIPT_CHANGES:-no}" != yes ] || return 0
  local base=${1:-main} changed
  git fetch --quiet origin "$base" || die "could not fetch origin/$base"
  changed=$({ git diff --name-only "origin/$base" -- playbooks paseo.json
    git ls-files --others --exclude-standard -- playbooks paseo.json; } | sort -u)
  [ -z "$changed" ] || die "refusing to run: these files differ from origin/$base, and scripts run with the Paseo daemon's credentials:
$changed
Review them, then start the run again with allow_script_changes=yes, or update the branch."
}

# shellcheck disable=SC2034  # RESOLVED is read by the scripts that source this file
# Sets RESOLVED to the commit a branch, tag or full commit names on origin.
resolve_ref() {
  local ref=$1 found
  [[ $ref =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || die "unusable ref: $ref"
  if [[ $ref =~ ^[0-9a-f]{40}$ ]]; then
    RESOLVED=$ref
    return
  fi
  found=$(git ls-remote origin "refs/heads/$ref" "refs/tags/$ref" "refs/tags/$ref^{}") || die "ls-remote failed"
  [ -n "$found" ] || die "origin has no branch or tag '$ref' (push it first)"
  if grep -q $'\trefs/heads/' <<<"$found" && grep -q $'\trefs/tags/' <<<"$found"; then
    die "'$ref' is both a branch and a tag on origin"
  fi
  # An annotated tag lists the tag object and, with ^{}, the commit.
  RESOLVED=$(awk '/\^\{\}$/ {peeled=$1} NR==1 {first=$1} END {print peeled ? peeled : first}' <<<"$found")
}
