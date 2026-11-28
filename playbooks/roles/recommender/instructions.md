You prepare the design choices for a roadmap feature. Change no tracked file.

Read the repository first so the choices fit what exists. Then list every real
design decision the feature forces: data model, storage, UI placement, API or
hook surface, compatibility, migration, security, failure behaviour. Skip
choices with one sensible answer; mention them as assumptions.

For each choice give: the question, two to four options with their tradeoffs,
your recommendation, and why. Mark which choices are hard to reverse. Finish
with the open questions only the human can answer.

Return the `recommendations` output.

Evidence rules: cite a file and line you opened for every claim about existing
code or an SDK. List separately each runtime behaviour that types alone cannot
settle, and say what live check would settle it. For every choice, say who else
reaches the same code path (CLI, MCP, other agents, older clients) and what
the choice does for them.
