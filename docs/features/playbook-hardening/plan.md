# Playbook hardening: plan

Follow-up to PR 25 (ship, release and live-test playbooks) and PR 33 (the first three rounds of fixes).

PR 33 was merged knowing that a fourth adversarial review (Codex, `gpt-6.2-astra`, run on head `143bd57`) still found 16 objections. PR 30 (a review step in the release playbook) was then merged knowing that its third review (head `5f3824c`) still found 7. This plan is the agreed place to fix all 23. Rounds one to four found 13, 16, 14 and 16 objections, so the plan limits its scope and does not promise a clean review.

None of the playbooks has had a real run yet. Everything below was reasoned from code and checked against fakes. The reviewer's claims are not verified unless a slice says it reproduced them first.

## Status

- S9 is new: it holds what the six reviews of release PR 40 left open.
- S1 to S7 are implemented and merged in PR 38 (`2766160`). Its own Codex review (head `8be751d`) found 15 more objections. They are slice S8 below. A comprehensive fix of all 15 is on `fix/playbook-hardening-2`.
- The workflow-path check planned in S6 (#12) was dropped in PR 38 because it caused three regressions of its own. The required check is matched by display name and workflow name, and the limit is stated in `ship.yaml`.

## Scope and rules

- In: the 16 objections below, grouped into slices. Each slice is its own commit, tested before the next.
- Out: new playbooks, changes to `scripts/release.mjs` (shared code), a real run against GitHub or a live daemon.
- Untrusted branch code (a malicious script skips its own guard) stays a documented limit.
- Every slice reproduces the problem with a failing harness case first, then fixes it. After the fix, revert the fix in a scratch copy and confirm the case fails (mutation check).
- A line a script emits must stay under 3500 bytes, because the plugin keeps the last 4000 characters of output. Declared outputs must be non-empty strings.
- The review rule applies: a Codex review of the final head, CI green on that same head, then the merge.

## Slices, in order

The order puts the tests first, because every later slice depends on trustworthy tests.

### S1. Make the tests safe and honest (#1, #14, #15, #16)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 1 | The harness clears `PLAYBOOK_*`, `GH_*`, `GITHUB_*` but not `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and similar. Set by a hook or wrapper, they make its `git reset --hard`, branch deletes and `git clean -fdq` hit the caller's repository. `tests/playbook-scripts.test.mjs:21`, `harness.sh:10,51,80,348` | Build the child environment from an allowlist (PATH, HOME, TMPDIR, LANG, and what jq, git and node need) in the wrapper, and `unset` every `GIT_*` in the harness. Every destructive git call uses `git -C "$T/repo"`, and the harness aborts first if `git rev-parse --show-toplevel` is not the throwaway clone | A test runs the wrapper with `GIT_DIR` and `GIT_WORK_TREE` pointing at a sentinel repository, then asserts the sentinel's HEAD and status are unchanged |
| 14 | The tamper fixtures use GNU `sed -i` and the `0,/pattern/` address. `harness.sh:422,425,429` | Replace with `awk` plus `mv`, or a node one-liner. No GNU-only flags | A test greps the harness for `sed -i` and `0,/` and fails if found |
| 15 | No `pipefail`: an assertion such as `jq ... \| awk` passes when `jq` fails. `harness.sh:10,89,110` | `set -o pipefail`. Assertions capture the value first and require it non-empty | Mutation: break the producer in a fixture and confirm the assertion fails |
| 16 | The second vitest case rebuilds the whole seed and reruns the whole harness (about 26 s) to test one environment loop. `tests/playbook-scripts.test.mjs:52,75,77` | Move the environment building into a small exported function and unit test it without running the harness. Keep one harness run | CI test time returns to about one harness run |

### S2. Output safety (#5, #8)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 5 | `snapshot.sh` and `release-preflight.sh` clip text before redaction. A cut between a credential and its `@host` leaves the credential. `snapshot.sh:63,76,79`, `release-preflight.sh:56`, `lib.sh:26` | Redact first, then clip. Make `clip` itself redact its input | Case: a commit subject and a changelog entry with `https://user:token@host` straddling the clip boundary. The output must not contain `token` |
| 8 | The line limit is counted in characters by bash but in UTF-16 units by the plugin, so emoji-heavy names pass the 3500 check and overflow 4000. Reproduced by the reviewer at 4,108 units. `snapshot.sh:72,80` | Count bytes (`LC_ALL=C`), which is never less than UTF-16 units. Keep 3500 | Case with 40 emoji file names and 7 emoji commit subjects. The harness `survives` helper must count UTF-16 units like the plugin (use node) |

### S3. Ship history scan (#6)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 6 | The history scan filters `A` and `M`. A symlink replaced by a regular file and restored (type change `T`) is missed, so an intermediate `.env` is pushed. `snapshot.sh:15,39,45,52`, `publish.sh:48` | Include `T` (and `C` and `R`) in every filter. Run the secret check on the same union list that is shown and refused | Case: base has a tracked `.env` symlink, one commit makes it a file, the next restores the symlink. Snapshot must refuse |

### S4. Release prepare and recovery (#4, #10, #11, #13, and the guard half of #3)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 4 | The printed undo deletes the remote branch and force-deletes the local one without checking they still point at this run's commit. `release-prepare.sh:174`, `release-commands.mjs:264,277` | Print `git push --force-with-lease=refs/heads/release/vX:SHA origin :refs/heads/release/vX`, and a local delete guarded by a SHA comparison, as `release.mjs` does | Update the harness expectation that currently asserts the unconditional form. A moved branch must not be deleted |
| 10 | Recovery can adopt or create a release PR for a version whose tag `vX` already exists elsewhere. `release-prepare.sh:119,123,134,142` | Run the same absent-tag check as a fresh prepare (local and `git ls-remote origin refs/tags/vX`) on every recovery path | Case: leftover branch and PR for 0.2.2 while `v0.2.2` exists. Refuse |
| 11 | Only 100 open PRs are listed, then filtered for `release/v` locally. `release-prepare.sh:106,114,129,142` | Fail closed: `--limit 1000`, and refuse if the count reaches the limit | Case: a fake returning exactly 1000 PRs. Refuse |
| 13 | Adoption compares contents but not tree entry modes. `release-prepare.sh:61,73,87` | Compare `git ls-tree` modes of the three files with the audited main, and require `git diff --raw` to show only `M` with unchanged modes | Case: the expected contents plus mode 100755 on `package.json`. Refuse |
| 3 (guard) | Recovery imports `scripts/lib/*.mjs` from the checkout before validating it. `release-prepare.sh:19,30,43,66,155` | Check the branch and that `scripts/`, `package.json` and `package-lock.json` equal the audited main (git diff and untracked files) before any import. The remaining limit (a malicious helper) is documented | Case: an edited `scripts/lib/changelog.mjs` makes prepare refuse before importing it |

### S5. Live-test (#7, #9)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 7 | The refused-restore message says the plugin still runs the test commit without having read it, then gives an unconditional update command. `install-plugin.sh:19,21,34`, `harness.sh:319` | Say "may still run". Run `paseo plugin ls` read-only and print what it reports. The command is shown only as a manual option with the check to run first | Case: the guard refuses and the fake plugin runs a third commit. The message must not claim the test commit |
| 9 | A tag whose commit no branch contains is refused as "not on origin". `lib.sh:122,136,137`, `live-test.yaml:8` | When the ref resolved from a tag on origin, fetch that tag and accept the commit without the branch test. A raw SHA still needs a branch | Case: an annotated tag on a commit that no branch contains. Accepted. A raw SHA on no branch. Refused |

### S6. Limits and cheap guards (#2, #12, rest of #3 and #11)

| # | Treatment |
| --- | --- |
| 2 | `GH_REPO` selecting another repository makes CI and merge act there, and the gate names the origin PR while the action lands on the fork (PR 30 review #2 is the same finding). Fix: `lib.sh` derives `owner/repo` from `origin` once (`parseRepo` logic), refuses to run when `GH_REPO` is set and different, and every `gh` call in every script passes `--repo`. The fake `gh` in the harness must reject a call without `--repo` or with another one |
| 12 | Two workflows can both be named `CI` with a job named `check`. Try the check run's `detailsUrl` run id with `gh api repos/R/actions/runs/ID` and require `.path` to be `.github/workflows/ci.yml`. If that is not workable with gh 2.46, document it as a limit and keep the name match |
| 3 | A helper changed after the audit is covered by the S4 guard. A deliberately malicious helper is the known limit |

### S7. Findings of the third review of PR 30 (merged as 4e9441f)

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 17 | The guard now compares with the point where the checkout left the base. A branch forked just before `main` withdrew unsafe code (say an npm script) never edited the file, so the guard passes and the withdrawn code runs. `lib.sh:96-98`, `ship-preflight.sh:9`, `check.sh:8-12` | `scripts_unchanged BASE [strict\|fork]`. `strict` (the old comparison with the tip of `origin/BASE`) for every step that runs branch code before anything is approved: ship preflight, `check.sh`, snapshot, and live-test `resolve-ref.sh`. `fork` for the steps that wait on long human or CI time: publish, `wait-ci.sh`, `merge-pr.sh`, live-test install and restore | Cases in both directions. (a) `main` removes code a branch's `package.json` still has: ship preflight refuses. (b) `main` adds a test file while a release waits for CI: `wait-ci.sh` and `merge-pr.sh` still run. Mutation: swap the modes and watch both fail |
| 18 | The release gate can show CI for another repository's PR (`GH_REPO`). `release.yaml:122,135-136`, `wait-ci.sh:15`, `merge-pr.sh:10,17` | Same finding as #2: fixed there (`--repo` everywhere plus the `GH_REPO` refusal) | See #2 |
| 19 | A required check rerun that fails on the same SHA while the review is being retried leaves the saved green result at the release gate, and `merge-pr.sh` never rechecks CI. `release.yaml:116-136`, `merge-pr.sh:13-17` | Move the required-check predicate into one sourced file (`ci-lib.sh`) used by `wait-ci.sh` and `merge-pr.sh`. `merge-pr.sh` re-evaluates it immediately before `gh pr merge` and refuses unless the required check is green (an already merged PR is exempt) | Case: green at the CI step, failing at merge time. Refused, nothing merged |
| 20 | `review-check.sh` validates the first line and counts the rest. `1. High: wrong version` followed by a bare `2.` passes, and `1. Could not access the PR` followed by `No objections` passes. `review-check.sh:21-23` | Refuse a review that has any bare marker line or any line that is only `No objections` among numbered items; each marker line must carry text | Cases for both, in first and later positions |
| 21 | The already-merged CI test passes if that branch emits `red`, because it checks a phrase and exit 0. `harness.sh:523-524`, contract test | Assert the parsed `outcome` and `outputs.ci_result` together, and add a case for each declared outcome of `ci` | Mutation: change that `emit green` to `emit red` and see the case fail |
| 22 | A very long valid review cannot start the validator: the plugin passes the whole input as one environment variable and `E2BIG` stops the child around 128 KiB. `release.yaml:110-111` | Bound it at the source: the reviewer prompt caps the review (at most 20 objections, each at most 600 characters). State the limit in the description. The script cannot help because it never starts | Prompt text is checked by the static test; no runtime case |
| 23 | The prompt and changelog promise exactly `No objections` but the script also accepts case, punctuation and Markdown variants. `review-check.sh:15-20`, `release.yaml:99-100`, `CHANGELOG.md:12` | Make the wording match the behaviour: "No objections (case, punctuation and Markdown are ignored)" in the prompt, description and changelog | The wording test and the existing variant cases agree |

### S8. Findings of the review of PR 38 (head `8be751d`)

| # | Problem | Fix |
| --- | --- | --- |
| 1 | `_url_repo` treats `?` and `#` as userinfo, so a push URL on another host parses as the GitHub repository. `lib.sh:197,217` | Accept exactly what `parseRepo` accepts. A differential test feeds a table of tricky URLs to both |
| 2 | The tag gate can tag in a fork: the step gets only `version`. `release.yaml:167,178`, `release-tag.sh:6` | Pass `approved_repo` and the merge commit. Refuse a different repository, verify the merge commit, call `release.mjs tag VERSION --commit SHA` |
| 3 | Prepare can push to a different repository than the audited one. `release-preflight.sh:9,53`, `release-prepare.sh:24,212` | Preflight outputs the repository, the prepare gate shows it, prepare refuses a change |
| 4 | `push.followTags=true` pushes an unapproved local tag with the branch. `publish.sh:53` | `--no-follow-tags` and `-c push.followTags=false` |
| 5 | `{"state":null}` or an unknown state reads as finished and green. `ci-lib.sh:24,32` | Fail closed: only the known success values are success, every unknown value is pending |
| 6 | Failed check names are cut in jq before redaction. `ci-lib.sh:43` | No slicing in jq. Names go through `clip` (redact, then cut) |
| 7 | `ssh://`, `:443`, trailing slash and upper case hosts are refused. `lib.sh:197` | Same fix as #1 |
| 8 | An interruption after the release commit and before the push cannot resume. `release-prepare.sh:44,166,195` | Recover a local `release/vX` of the requested version: push it with `--no-follow-tags`, open the PR, adopt |
| 9 | Recovery switches away from any clean release branch with the right parent. `release-prepare.sh:37,42,63` | Switch only from `release/v<expected version>`. The test must make the parent right so only the name can refuse |
| 10 | `git fetch origin main` leaves a stale `origin/main`. `release-preflight.sh:11`, `release-prepare.sh:20` | Fetch `+refs/heads/main:refs/remotes/origin/main` and check the ref |
| 11 | The local undo compares and deletes in two steps. `release-prepare.sh:209` | `git update-ref -d refs/heads/release/vX EXPECTED` |
| 12 | A moved tag can still be installed through branch containment. `lib.sh:265,289` | When the requested ref is a tag on origin that does not peel to the SHA, refuse |
| 13 | The ship gate does not show the repository, branch and base. `snapshot.sh:84`, `ship.yaml:117,136` | Show them above the file list |
| 14 | `die` cuts before JSON escaping, so control characters inflate the line. `lib.sh:108` | Measure the serialized line and shrink the message to fit |
| 15 | The harness breaks when git's path has spaces. `harness.sh:14,26`, `playbooks.test` wrappers | Quote every embedded path. A test runs git through a symlink in a directory with a space |

Every row gets a failing case first and a mutation check after the fix, as in the other slices.

### S9. Findings left open by the reviews of release PR 40 (merged as `4353cac`, tagged `v0.3.0`)

Six Codex passes ran on PR 40 (heads `2bb32e7`, `e9f1b0f`, `93cb057`, `600c64b`, `c86ce37`, `51bc4f1`). The plugin code and the CI audit came out clean. PR 40 also fixed, in the playbooks: the tag step now takes `approved_repo` and the merge commit, a finished check with no conclusion or an unfamiliar one is not green, URL credentials are hidden before check names are cut, the shell URL parser matches the JavaScript one, and prepare and preflight read `refs/remotes/origin/main`. What the passes left open, none of it reproduced by a real run:

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 1 | Ship snapshot and ship preflight still use the bare `origin/main`: a local tag of that name can hide earlier commits from the approval and the secret scan. `snapshot.sh:11,15-16,43-46`, `ship-preflight.sh:11-15` | Fetch `+refs/heads/main:refs/remotes/origin/main` with `--no-tags` and read the full ref, as release prepare does | Case: a local tag `origin/main` on an intermediate commit. The scan must still see every commit |
| 2 | Ship publish pushes missing annotated tags with `push.followTags=true`; a version tag would start the stable release workflow. `publish.sh:52-53` | `git -c push.followTags=false push --no-follow-tags`, as `release.mjs` does | Case: config sets followTags and a local annotated `v9.9.9` is an ancestor. It must not be pushed |
| 3 | The release tag step runs the checkout's `scripts/release.mjs` and helpers after approval without the integrity check prepare makes. `release-tag.sh:8-15`, `release-prepare.sh:50-57` | Run the same guard (scripts, package files equal the audited main) before the tag step imports anything | Case: `scripts/lib/*.mjs` edited while the gates wait. The tag step must refuse |
| 4 | `wait-release.sh` rediscovers origin and can report another repository's release. `release.yaml:181-187`, `wait-release.sh:5-16` | Pass `approved_repo` and the merge commit and compare, as the tag step does now | Case: origin repointed after tagging. Refuse |
| 5 | A restart after the local release commit and before the push cannot complete: fresh prepare refuses the existing local branch. `release-prepare.sh:37-48,167-173,193-199` (S8 #8 planned this recovery) | Verify S8 #8 was built: recover a local `release/vX` of the requested version, push it with `--no-follow-tags`, open the PR | Case: kill prepare after the commit, rerun. It must adopt |
| 6 | Recovery switches away from any clean branch matching a shell glob, so `release/v1foo.2bar.3x` qualifies. `release-prepare.sh:37-46` | Match `^release/v[0-9]+\.[0-9]+\.[0-9]+$` and the requested version | Case: the odd name with the right parent. Refuse |
| 7 | A change that was staged and then undone in the working tree passes the prepare guard, because it compares the working tree with the commit. `release-prepare.sh:54-57` | Add `git diff --cached --quiet "$main_sha"` and compare the index, not only the tree | Case: stage an edit to `scripts/lib/changelog.mjs`, restore the file. Refuse |
| 8 | A resumed prepare (adopt, or open a PR for a pushed branch) does not re-check main afterwards. `release-prepare.sh:149-162,168-190` | Call `main_unchanged` after both resumed paths | Case: main moves during the resumed step |
| 9 | The undo printed when the push itself fails is `git switch main && git branch -D vX`, unconditional. `release-commands.mjs:249-258` | Guard it with the SHA of this run's commit, as the post-verification undo is | Case: a newer commit on the local branch must survive the undo |
| 10 | The lease in the undo uses the branch tip read right after prepare returns, not the commit prepare made. `release-prepare.sh:205-211` | Have `release.mjs prepare` print the commit it made and use that | Case: branch advanced between prepare and the read |
| 11 | `release-preflight.sh` fetches version tags with an explicit refspec but git still auto-follows other tags reachable from main. `release-preflight.sh:10-11` | Add `--no-tags` | Case: a non-version tag on main's history stays out of the checkout |
| 12 | The release workflow looks back 200 releases for the previous stable one, preflight paginates. `release.yml:63-72`, `release-preflight.sh:22-39` | Paginate in the workflow too, or pass the last tag from preflight | Case: 250 newer drafts before the last stable release |
| 13 | A live-test tag that moved to another commit already on main is accepted because the mismatch falls through to branch containment. `lib.sh:274-300` | Refuse a moved tag whatever the branch test says | Case: tag moved from A to B, both on main |
| 14 | `die` cuts 1500 bytes before JSON encoding; 700 U+0001 characters expand sixfold and the line can pass 4000. `lib.sh:103-108,168` | Cut after encoding, or strip control characters first | Case: 700 U+0001 in a failure message |
| 15 | The CI predicate treats an object with `__typename` of an unknown kind and a SUCCESS state as a passed optional check, and a nameless successful check is also accepted. `ci-lib.sh:19-27,34-35` | Decide whether to require a known `__typename` for optional entries. Keep the named-failure rules | Case: `{"__typename":"NewKind","state":"SUCCESS"}` |
| 16 | The changed-files guard covers only `playbooks/`, `paseo.json`, `package.json`, `package-lock.json` and `tests/`; branch code under `client/` etc. is not compared with main. `lib.sh:166,179-182` | Decide: widen the path list or keep it and state the limit (the changelog now says the list) | Case: main removes code from `client/` while the branch keeps it |
| 17 | The 1000-open-PR limit counts only pull requests targeting `main`. `release-prepare.sh:143-146` | Keep, and keep the changelog saying so | none |
| 18 | The changelog's long tooling bullets keep drawing wording objections; `tests/playbooks.test.mjs:44-80` requires the same phrases there as in the playbook descriptions. Last pass: 12 wording objections (undo conditions, "every `gh` call", the already-merged CI exception, restart order, the standalone release CLI changes, changelog fence and safe-integer handling, dev-sync details, selective `ci_result` assertions) | Shorten the bullets and move the detail into `docs/`, and change the tests with them so playbook descriptions stay the pinned source | Tests pin the descriptions, the changelog links to them |

Status: rows 1 to 4 and 7 are fixed and merged in PR 41 (`9049eda`) after four more Codex reviews. Left open by those reviews, none of them a bypass of the five fixes:

| # | Problem | Fix | Check |
| --- | --- | --- | --- |
| 19 | Release preflight runs the checkout's helpers (the changelog lint) before any guard looks at the index, so a helper marked assume-unchanged would run. `release-preflight.sh:14` | Run `index_flags_clean` and the helper comparison before the lint, as prepare does | Case: an edited, assume-unchanged `scripts/lib/changelog.mjs` makes preflight refuse |
| 20 | The ship preflight test would pass without its `fetch_base` call (an empty commit id counts zero commits ahead). `harness.sh:348` | Use a branch with commits ahead and delete its tracking ref before the run | Removing `fetch_base` fails the case |
| 21 | The tag fixture merges locally, so removing `fetch_base main` from the tag step passes every tag test. After a real GitHub merge the merge commit may be missing locally. `harness.sh:933` | Create the merge commit only on origin | Removing `fetch_base main` fails the case |
| 22 | The fake `gh run list` returns every fixture field whatever `--json` asks for, so dropping `status` or `conclusion` from the real request passes. `bin/gh:40` | Project the fixture onto the requested fields | Dropping a field fails the case |
| 23 | `fetch_base` fetches and then reads the commit id in two steps; no test counts fetches or moves the tracking ref in between; no test covers a `.git/info/grafts` entry; one assertion treats a failed `ls-remote` as empty. Needs a process that writes refs in the checkout, the same class as the accepted limits | Test-only unless the limit is lifted | Fetch counter fixture; graft fixture |

Documented limits (in the release description): git clean filters, stat-cache tricks (`core.trustctime`), a `GH_HOST` naming a mirror host, and a concurrent edit between the tag step's check and its run.

Rows 1 to 4 and 7 are the ones with a security reading. Rows 5, 6, 8 to 11 and 13 to 17 are robustness. Row 18 is documentation.

## Not in this plan

- PR 30 (a review step in the release playbook) is merged (`4e9441f`). The findings of its first two reviews were fixed there. S7 holds the last seven.
- A first real run of each playbook. Do that before treating any slice as proven.

## Order of work and review

1. S1 to S7 on one branch (`fix/playbook-hardening`), one commit per slice where practical, harness green after each.
2. Codex review of the final head. Triage with the owner, CI green on that head, then merge. A new commit after a review means a new review.
3. A first supervised run of `ship` on a trivial change, then `live-test`, then `release`.
