#!/usr/bin/env bash
# The engine accepts a whitespace-only string as a declared output, so a blank or malformed review
# would reach the merge gate looking like a review. Accept only exactly "No objections" or a
# numbered list of objections (the shape the change-reviewer role is told to return).
. "$(dirname "$0")/lib.sh"

review=${PLAYBOOK_INPUT_REVIEW_OBJECTIONS-}
trimmed=$(printf '%s' "$review" | awk 'NF {f = 1} f {print}' | sed -e 's/[[:space:]]*$//')
[ -n "$trimmed" ] || die "the review is blank: it did not run properly. Run it again."

first=$(printf '%s\n' "$trimmed" | awk 'NF {print; exit}' | sed -e 's/^[[:space:]*_]*//' | tr '[:upper:]' '[:lower:]')
case $first in
  "no objections"*)
    verdict="No objections" ;;
  1.* | 1\)*)
    count=$(printf '%s\n' "$trimmed" | grep -cE '^[[:space:]]*[0-9]+[.)][[:space:]]' || true)
    verdict="$count numbered objection(s)" ;;
  *) die "the review is neither exactly No objections nor a numbered list, so it is not a usable review: $(clip 200 "$first")" ;;
esac

outputs=$(jq -cn --arg verdict "$verdict" '{review_verdict: $verdict}')
emit "" "review accepted: $verdict" "$outputs"
