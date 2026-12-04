#!/usr/bin/env bash
# The engine accepts a whitespace-only string as a declared output, so a blank or malformed review
# would reach the merge gate looking like a review. Accept only exactly "No objections" (nothing
# after it) or a numbered list of objections, each marker followed by text (the shape the
# change-reviewer role is told to return). Every pipeline reads all its input: under pipefail an
# early exit of awk or head would turn a long valid review into a "Broken pipe" failure.
. "$(dirname "$0")/lib.sh"

review=${PLAYBOOK_INPUT_REVIEW_OBJECTIONS-}
trimmed=$(printf '%s' "$review" | sed -e 's/[[:space:]]*$//' | awk 'NF {f = 1} f {print}')
[ -n "$trimmed" ] || die "the review is blank: it did not run properly. Run it again."

lines=$(printf '%s\n' "$trimmed" | awk 'NF {n++} END {print n + 0}')
first=$(printf '%s\n' "$trimmed" | awk 'NF && !seen {print; seen = 1}')
plain=$(printf '%s' "$first" | tr '[:upper:]' '[:lower:]' | sed -e 's/^[[:space:]*_#>]*//' -e 's/[[:space:]*_.!]*$//')
item='^[[:space:]]*[0-9]+[.)][[:space:]]+[^[:space:]]'

if [ "$plain" = "no objections" ]; then
  [ "$lines" -eq 1 ] || die "the review says No objections but is followed by more text ($lines lines), so it contradicts itself"
  verdict="No objections"
elif printf '%s\n' "$first" | grep -Eq "$item"; then
  count=$(printf '%s\n' "$trimmed" | grep -Ec "$item" || true)
  verdict="$count numbered objection(s)"
else
  die "the review is neither exactly No objections nor a numbered list (1. text), so it is not a usable review: $(clip 200 "$first")"
fi

outputs=$(jq -cn --arg verdict "$verdict" '{review_verdict: $verdict}')
emit "" "review accepted: $verdict" "$outputs"
