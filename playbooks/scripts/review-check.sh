#!/usr/bin/env bash
# The engine accepts a whitespace-only string as a declared output, so a blank or malformed review
# would reach the merge gate looking like a review. Accept only "No objections" alone on one line
# (case, at most ONE trailing full stop or exclamation mark, and surrounding bold, italic, heading or quote markers ignored) or a numbered list of objections (1. text), every marker
# line carrying text. A bare marker (1.) or a No objections line among the items is refused: the
# review would contradict itself or hide an objection. One awk pass reads all the input, so under
# pipefail nothing exits early and breaks a pipe.
. "$(dirname "$0")/lib.sh"

review=${PLAYBOOK_INPUT_REVIEW_OBJECTIONS-}
trimmed=$(printf '%s' "$review" | sed -e 's/[[:space:]]*$//' | awk 'NF {f = 1} f {print}')
[ -n "$trimmed" ] || die "the review is blank: it did not run properly. Run it again."

# Prints: nonblank-lines  no-objections-lines  item-lines  bare-marker-lines  first-line-kind
# The first line is judged strictly (only No objections with Markdown and . or ! around it). Every
# other line is judged loosely, so a contradiction cannot hide behind a bullet, a comma, backticks,
# a list number or Unicode spaces: such a line that is only No objections counts as a contradiction,
# and a line that is only a list number (2.  - 2.  `2.`  2 .  2.<nbsp>) counts as a bare marker.
stats=$(printf '%s\n' "$trimmed" | LC_ALL=C awk '
  /^[[:space:]]*$/ { next }
  {
    n++
    u = tolower($0)
    gsub(/\302\240|\342\200[\200-\212\250\251\257]|\342\201\240|\357\273\277|\342\200[\213-\215]|\342\201\237|\343\200\200/, " ", u)
    gsub(/[[:space:]]+/, " ", u)
    plain = u; sub(/^[[:space:]*_#>]+/, "", plain); sub(/[[:space:]*_]+$/, "", plain); sub(/[.!]$/, "", plain); sub(/[[:space:]*_]+$/, "", plain)
    kind = "other"
    if (plain == "no objections") { noobj++; kind = "none" }
    s = $0; sub(/^[[:space:]]+/, "", s)
    if (match(s, /^[0-9]+[.)]([[:space:]]|$)/)) {
      rest = substr(s, RLENGTH + 1); gsub(/[[:space:]*_`~#>]/, "", rest)
      if (rest != "") { items++; kind = "item" }
    }
    loose = u; sub(/^[[:space:][:punct:]]+/, "", loose)
    if (loose ~ /^[0-9]+ ?[.)][[:space:][:punct:]]*$/) bare++
    sub(/^[0-9]+ ?[.)]/, "", loose); sub(/^[[:space:][:punct:]]+/, "", loose); sub(/[[:space:][:punct:]]+$/, "", loose)
    if (loose == "no objections" && kind != "none") noobj++
    if (n == 1) { first = kind; firstline = $0 }
  }
  END { print n + 0, noobj + 0, items + 0, bare + 0, first }')
read -r lines noobj items bare firstkind <<<"$stats"
first=$(printf '%s\n' "$trimmed" | awk 'NF && !seen {print; seen = 1}')

if [ "$firstkind" = none ]; then
  [ "$lines" -eq 1 ] || die "the review says No objections but is followed by more text ($lines lines), so it contradicts itself"
  verdict="No objections"
elif [ "$firstkind" = item ]; then
  [ "$bare" -eq 0 ] || die "the review has $bare numbered marker line(s) with no text (such as 2.): every objection needs its text"
  [ "$noobj" -eq 0 ] || die "the review mixes numbered objections with a No objections line, so it contradicts itself"
  verdict="$items numbered objection(s)"
else
  die "the review is neither No objections nor a numbered list (1. text), so it is not a usable review: $(clip 200 "$first")"
fi

outputs=$(jq -cn --arg verdict "$verdict" '{review_verdict: $verdict}')
emit "" "review accepted: $verdict" "$outputs"
