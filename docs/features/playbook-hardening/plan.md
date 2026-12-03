# Playbook hardening: plan

Follow-up to PR 25 (ship, release and live-test playbooks) and PR 33 (the first three rounds of fixes).

PR 33 was merged knowing that a fourth adversarial review (Codex, `gpt-6.2-astra`, run on head `143bd57`) still found 16 objections. This plan is the agreed place to fix them. Rounds one to four found 13, 16, 14 and 16 objections, so the plan limits its scope and does not promise a clean review.

None of the playbooks has had a real run yet. Everything below was reasoned from code and checked against fakes. The reviewer's claims are not verified unless a slice says it reproduced them first.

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
| 2 | `GH_REPO` selecting another repository makes CI and merge act there. Fail closed: `lib.sh` refuses to run when `GH_REPO` is set and different from the repository derived from `origin`. State the residual case in the descriptions |
| 12 | Two workflows can both be named `CI` with a job named `check`. Try the check run's `detailsUrl` run id with `gh api repos/R/actions/runs/ID` and require `.path` to be `.github/workflows/ci.yml`. If that is not workable with gh 2.46, document it as a limit and keep the name match |
| 3 | A helper changed after the audit is covered by the S4 guard. A deliberately malicious helper is the known limit |

## Not in this plan

- PR 30 (a review step in the release playbook) is separate. Its own review found medium and low issues (reviewer diff direction, blank review, prompt, description conflict with PR 33). It is rebased and fixed after PR 33, before this work, so that S4 edits the final `release.yaml`.
- A first real run of each playbook. Do that before treating any slice as proven.

## Order of work and review

1. PR 30: rebase, fix its four findings, review, merge.
2. S1 to S6 on one branch, one commit per slice, harness green after each.
3. Codex review of the final head. Triage with the owner, CI green on that head, then merge.
4. A first supervised run of `ship` on a trivial change, then `live-test`, then `release`.
