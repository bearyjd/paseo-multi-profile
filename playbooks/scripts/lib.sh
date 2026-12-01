# shellcheck shell=bash
# Shared by the script steps. Sourced, never run.
# A script's result is the JSON object on its last stdout line.
set -euo pipefail

# emit <outcome|""> <summary> [outputs-json]: an empty outcome means the step's first one.
emit() {
  local outputs=${3:-}
  [ -n "$outputs" ] || outputs='{}'
  jq -cn --arg outcome "$1" --arg summary "$2" --argjson outputs "$outputs" \
    '{summary: $summary, outputs: $outputs} + (if $outcome == "" then {} else {outcome: $outcome} end)'
}

die() {
  printf '%s\n' "$1" >&2
  jq -cn --arg summary "$1" '{summary: $summary}'
  exit 1
}

# "Not yet": the plugin runs the check again after script.poll.
not_yet() {
  printf '%s\n' "$1"
  exit 75
}

require_clean_tree() {
  local dirty
  dirty=$(git status --porcelain) || die "git status failed"
  [ -z "$dirty" ] || die "working tree is not clean:
$dirty"
}

# The branch to ship from; never the base, main or dev.
feature_branch() {
  local branch
  branch=$(git branch --show-current)
  [ -n "$branch" ] || die "detached HEAD: check out a feature branch first"
  case "$branch" in
    "$1" | main | dev) die "on $branch: ship from a feature branch" ;;
  esac
  printf '%s' "$branch"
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
