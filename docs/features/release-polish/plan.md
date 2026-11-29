# Release polish: final implementation plan (reconciled)

Accepted choices: 1(c), 2(a), 3(b), 4(b), 5(b), 6(a). Q1–Q6 take the recommended defaults: no PAT; dev trails main; CHANGELOG is not added to `files`; screenshots go to assets/; tagging is done by a human; no recapture.

> Superseded in part: H1–H5 are resolved in [specs.md](specs.md#resolved-questions). Where this plan differs (the H1 gate on S6, the M4 `media: []` branch, S6 order), specs.md wins.

New decision gate (at plan time): S6 is blocked on H1. The web gallery renders the registry listing's media through `new URL(t)` with no base, so whether relative paths work is unverified.

## Evidence

I opened all of these myself.

- E1. The 0.18.1 manifest.js:
  - The asset path rule is at :11-19.
  - `media` accepts an asset path or an https URL (:25).
  - `icon` must be a png (:24).
  - The root object is not strict (:20).
- E2. A manifest that fails to parse:
  - throws (manifest.js:35);
  - aborts installDirectory (index.js:224) and git installs (managed-source.js:137);
  - in listPlugins, loses name, icon and media (index.js:188-194).
- E2b. A directory install whose ID is already configured is rejected (index.js:229-231).
- E3. A git install runs `clone --no-checkout` and then checks out the full commit (managed-source.js:126-137, 397-410, 442-444). Nothing there references `files`.
- E3b. The gallery uses `listingImages(listing)`, which keeps `listing.media` entries whose `pluginMediaKind` is image, and `pluginMediaKind` calls `new URL(t)`. Images are drawn with `resizeMode:"cover"`. Source: the installed web-ui index-06aa0827….js. Listing data comes from the registry (registry.d.ts:35 `media: string[]`; registry.js:70).
- E4. There is no branch protection and there are no rulesets.
- E5. origin/main is 9 ahead of origin/dev and 0 behind. dev's tree has only ci.yml under workflows. No dev-latest release exists; this does not prove the workflow never ran.
- E6. gh 2.46 help does not say how `--notes-file` and `--generate-notes` combine.
- E7. Release bodies exist for v0.1.0, v0.1.1 and v0.2.0. History includes direct commits before PR #2 (8aebb9f, 845750c), so backfill uses the release bodies.
- E8. Typecheck and test setup:
  - tsconfig covers only .ts and .tsx, and allowJs is off.
  - There is no vitest config.
  - Whether vitest collects `.mjs` tests is unverified.
- E9. docs/screenshots is referenced only at README.md:18 and docs/features/agent-defaults/specs.md:24.
- E10. There is no scripts/ dir and no CHANGELOG.md. package.json has scripts at :18-22 and `files` at :5-17.
- E11. Current workflows:
  - release.yml:6-8 triggers on numeric v tags only.
  - release.yml:24-37 runs the version and ancestry checks.
  - dev-release.yml:7-9 triggers on push to dev.
  - dev-release.yml:30-35 moves the tag with a forced push.
  - ci.yml:4-5 runs on pushes to main and dev; ci.yml:14-20 checks out the event ref.
  - The README Releases section is README.md:28-32.

Runtime behaviour that is unknown and probed in S0: R1 (do GITHUB_TOKEN pushes trigger workflows), R2 (how gh combines notes), R3 (whether media is accepted and rendered, and on 0.17.4), R7 (whether a token push that touches .github/workflows/ is refused).

## S0: probes

This slice is gated, and nothing from it merges. A human runs the probes or approves them, because they push refs. Throwaway refs are named `probe/*` and `vprobe-*`, and are deleted afterwards.

### S0.a R2: how notes combine (on a fork)

Steps:
1. Fork the repo, or use a scratch repo, with the candidate release.yml (S3, B1 variant) on the fork's default branch.
2. Tag `v9.0.0` on a base commit. Merge one trivial PR titled `PROBE-PR`. Add a `## [9.0.1]` section containing `PROBE-HUMAN` and set the version to 9.0.1. Tag `v9.0.1`.
3. Within 15 minutes, read the run conclusion for release.yml at that SHA. Then run `gh release view v9.0.1 --json body`. Record:
   - whether `PROBE-HUMAN` is present;
   - whether `PROBE-PR` or the generated "Full Changelog" text is present;
   - the order;
   - `gh --version` on the runner, from a step in the job.
4. Delete the fork releases and tags.

| Marker | Generated text | Branch |
|---|---|---|
| yes | yes, human first | B1: S3 as written |
| yes | yes, generated first | B2: S3 as written; note the order in the README |
| yes | no | B3: build the body by calling `gh api repos/{o}/{r}/releases/generate-notes -f tag_name=… -f previous_tag_name=…` and taking `.body`. It is one response, not paginated. Append it and pass only `--notes-file`. |
| no | yes | B4: same as B3 |
| no | no | Stop and re-plan |
| gh errors (flags conflict) | n/a | B3 |
| Run not finished in 15 min, or failed for an unrelated reason | n/a | Inconclusive: fix and rerun once, then stop |

### S0.b R1 and R7: what GITHUB_TOKEN pushes trigger and may do

Setup:
1. A human creates `probe/r1-dst` from main plus one commit that adds `.github/workflows/probe-dst.yml`. It triggers on push to `probe/r1-dst`, has `permissions: contents: write`, and pushes the tag `probe-r1-fired-${{ github.sha }}` (full SHA).
2. Control: a human pushes one more commit to dst. Within 10 minutes, `gh run list --workflow probe-dst.yml --branch probe/r1-dst --json headSha,status,conclusion` must show a completed success at that full SHA, and the tag must exist. If the control fails, fix the detector and do not continue.
3. `probe/r1-src` holds `probe-src.yml`, which has `contents: write` and fetch-depth 0. It does two pushes and records each exit code and stderr:
   - (i) fast-forward dst by a commit that leaves .github/workflows unchanged;
   - (ii) fast-forward dst by a commit that changes a file under .github/workflows/.

Observation: for 15 minutes after each push, look for a probe-dst run at that exact SHA, and look for the tag.

Outcomes per push:
- ok-fired: a completed run at the SHA and the tag exists.
- ok-silent: no run at the SHA by the deadline.
- perm-reject: stderr mentions workflow or permission.
- transport-error: any other failure; retry once.
- inconclusive: a run is queued or still running at the deadline, or the run failed while writing the tag.

| (i) | (ii) | Branch |
|---|---|---|
| ok-silent | ok-silent | C1: S5 as written |
| ok-fired | ok-fired | C2: S5 without a publish job in dev-sync; the dev-release.yml push trigger publishes |
| ok-silent | perm-reject | C3: C1 plus the workflow-file fallback |
| ok-fired | perm-reject | C4: C2 plus the workflow-file fallback |
| perm-reject or transport-error twice | any | Stop and re-plan (Q1 PAT, or 4(a)) |
| any inconclusive, or (i) and (ii) disagree on firing | n/a | Rerun once, then stop and re-plan |

Delete the probe branches and tags afterwards.

### S0.c R3: media (also settles H1)

Steps:
1. Branch `probe/media`:
   - `git mv` the three PNGs to assets/screenshots/;
   - set `media` to those paths;
   - restore or keep the manifest exactly as intended (no missing-file variant on this branch);
   - push.
2. On an isolated 0.18.1 daemon, or with `--id mp-probe`, run `paseo plugin install github:bearyjd/paseo-multi-profile --ref probe/media`. Then record from `paseo plugin ls --json`:
   - the commit, which must equal the probe/media SHA;
   - `media`, which must list the three paths;
   - that there is no error.
3. In the install directory, record whether the three PNGs exist, and whether `tests/profiles.test.ts` exists. That file is excluded by `files`, so it is the control for filtering.
4. Missing-file variant, on a separate scratch directory install with `--id mp-probe-missing` and `media: ["assets/missing.png"]`: record whether it is accepted.
5. Registry listing (H1):
   - Find how this plugin is listed and whether the registry turns relative manifest media into absolute URLs.
   - If a registry listing for the candidate commit can be produced, for example on a staging registry, open the gallery on web or desktop and on mobile.
   - Record whether three identifiable screenshots render, and how they are cropped.
   - If no listing for the candidate revision can be viewed, the result is inconclusive.
6. 0.17.4: in a new empty dir outside the repo, run `npm pack @getpaseo/server@0.17.4` and extract it. Do not execute its code. Read plugins/manifest.js. If its schema is a pure literal, validate the exact candidate manifest against it by reading. Otherwise run that schema only in an isolated scratch project, or record "unknown".

| 0.18.1 lists it | Files present in git install | Gallery renders 3 | 0.17.4 accepts the exact manifest | Branch |
|---|---|---|---|---|
| yes | yes | yes | yes | M1: S6 with relative paths |
| yes | yes | no, because relative paths are not resolved | yes | M1b: S6 with https URLs pinned to the release tag, if H1 picks (b). Re-probe step 5 with the URLs. |
| yes | yes | yes | no | M2: stop. The human raises `requirements.paseo` or defers. |
| yes | yes | yes | unknown | M3: stop. The human accepts the risk or raises the requirement. |
| yes | yes | yes, but cropped badly | any | M4: ship the move and the CI check with `media: []`, and report |
| yes | no | any | any | M4 |
| no | any | any | any | Stop and re-plan |
| any | any | inconclusive | any | Stop. H1 is unresolved and S6 waits. M4 is never chosen on an inconclusive result. |

## S1: lockfile version sync (Choice 3)

- package-lock.json: change lines 3 and 9 from 0.0.0 to 0.2.0.
- ci.yml: after the manifest sanity step (:40-41), add the step "Lockfile version matches". It compares `package.json.version`, `lock.version` and `lock.packages[""].version`, and on a mismatch prints `::error::` with all three values and exits 1.
- Test: CI green. Flip one value locally and see the check fail. `npm ci` still passes.
- Renovate (R5, unverified): fix any failing Renovate PR in that PR; do not weaken the check.

## S2: CHANGELOG and parser

- CHANGELOG.md:
  - Keep a Changelog format, with exactly one persistent `## [Unreleased]` heading.
  - Sections 0.2.0, 0.1.1 and 0.1.0, backfilled from the release bodies (E7) with their publishedAt dates.
  - Compare link references at the bottom.
- scripts/lib/changelog.mjs, pure functions:
  - `findSection(text, version)` matches the exact heading regex `^## \[<escaped>\]( |$)`, so 0.2.0 does not match 0.2.01.
  - `unreleasedBody(text)`.
  - `rollUnreleased(text, version, date, repoUrl)`.
  - `nextVersion(current, arg)`: patch, minor, major, or an explicit `x.y.z` greater than the current version. Prereleases are rejected.
- Match rules:
  - 0 headings: error "no section".
  - 1 heading: use it. An empty body is an error, except that `unreleasedBody` reports empty to its caller.
  - More than 1: error "duplicate section", and nothing is used.
  - `rollUnreleased` needs exactly one Unreleased heading and zero headings for the target version. Otherwise it changes nothing.
- scripts/release.mjs `notes <tag>`: strip the leading v, validate the version, print the body, and exit 1 on any error.
- tests/release.test.mjs: table tests covering 0, 1 and several matches; the prefix trap; CRLF; the last section running up to the link refs; bump arithmetic; and bad arguments. Confirm vitest collects the `.mjs` file. If it does not, add a trivial vitest.config.ts with `include`.
- ci.yml: add the step "Changelog has notes for current version", which runs `node scripts/release.mjs notes v$(node -p …version) > /dev/null`.
- Test: `npm run check` and CI green. `node scripts/release.mjs notes v0.2.0` prints the section.

## S3: stable notes from the changelog (needs S0.a and S2)

Changes to release.yml:
- In verify, after :37, add "Changelog section exists". On failure it prints `::error::` with: "Do not move this tag. Add the section and release the next patch version."
- In publish (:47-54), per B1/B2: write the notes to `$RUNNER_TEMP/notes.md`, then run `gh release create` with `--notes-file`, `--generate-notes` and `--verify-tag`.
- Per B3/B4: build the body with the generate-notes API, previous tag = the highest existing `v*` below this one. List tags with `gh api --paginate`.
- Add `timeout-minutes: 10` to verify and publish.
- Leave :24-37 unchanged.

Test: dry run on a fork per S0.a, with the candidate on the fork's default branch. Merge only when the body is as expected.

A tag pushed without a section is never deleted and re-pushed. Recovery is the next patch version (S7).

## S4: version-bump helper (Choice 2a; needs S2)

scripts/release.mjs gets two subcommands, `prepare <patch|minor|major|x.y.z>` and `tag <x.y.z> [--commit <sha>]`.

Common rules:
- Use `execFileSync` only, never a shell string.
- Set `GIT_TERMINAL_PROMPT=0`.
- Timeouts: 60 s for network commands, 120 s for `npm version` and for `git commit` (hooks and signing).
- Decision logic lives in pure lib functions that take the command results as input. Tests use an injected runner and never touch real git.
- A lock file at `$(git rev-parse --git-common-dir)/paseo-release.lock`, opened with `openSync(…, 'wx')`:
  - it records the pid and the time;
  - it is removed on exit;
  - if it already exists, exit 5 with instructions for removing a stale lock.
- The owner/repo is parsed from `git remote get-url origin` before any change; if parsing fails, exit before mutating.
- After mutation starts, any failure prints the steps already done and how to undo them.

`prepare`, preconditions:
- The tree is clean.
- The branch is main.
- After a fetch, HEAD equals origin/main.
- The next version comes from `nextVersion`.
- Tag vX is absent locally and remotely: `ls-remote` returning 0 lines means absent, 1 or more means present.
- Branch release/vX is absent locally and remotely.
- `unreleasedBody` is non-empty.

`prepare`, actions:
1. `switch -c release/vX`.
2. `npm version X --no-git-tag-version`.
3. Assert that package.json and both lockfile fields equal X. If not, abort with an undo hint.
4. Write the result of `rollUnreleased`.
5. `git add` package.json, package-lock.json and CHANGELOG.md explicitly, then commit, then `push -u`.
6. Run `gh pr create`. On any gh failure, reconcile with `gh pr list --head release/vX --base main --state all --json number,url,state`:
   - 0 PRs: exit 3, "open the PR by hand", and print the compare URL;
   - 1 PR: print it and exit 0;
   - several: exit 4 and take no action.
   - If gh itself cannot run, exit 3 with the compare URL.

`tag X`:
- Resolve the target:
  - `--commit` if given;
  - otherwise run `gh pr list --head release/vX --base main --state merged --json mergeCommit`: 0 results means exit 6, "pass --commit"; 1 means use its merge commit; several means exit 4.
- Check:
  - the target is an ancestor of origin/main after a fetch;
  - `git show <target>:package.json` has version X;
  - `findSection` at the target returns exactly one non-empty section.
- Reconcile the tag, comparing objects with `git ls-remote origin refs/tags/vX` (the peeled `^{}` line) and `git rev-parse`:
  - absent locally and remotely: `git tag -a vX -m vX <target>`, then push;
  - local tag only, pointing at target: push;
  - both present and equal to target: report done, exit 0;
  - any mismatch: exit 7 and change nothing.
- Print the Actions URL.
- The working branch is not required to be main for `tag`, because it reads objects only.

package.json scripts: `release:prepare` and `release:tag`.

Tests:
- Pure-function and command-boundary tests for: each precondition; the 0, 1 and several PR cases; every tag reconcile row; the lock already held; a timeout mid-push.
- A manual dry run on a fork.

Other callers: agents using the script via the CLI or MCP get the distinct exit codes, which S7 documents. The lock serializes runs across worktrees of one clone. Runs from separate clones race only at the push, and the push rejection stops the second one.

## S5: dev sync (Choice 4b; needs S0.b)

### S5.0: one-off fast-forward (a human)

1. Run `git fetch origin`.
2. Run `git push origin origin/main:refs/heads/dev`. It is a fast-forward and is not forced.
3. Verify:
   - dev-release.yml succeeded at that SHA;
   - `gh release view dev-latest` is a prerelease whose title has the short SHA;
   - `git ls-remote origin refs/tags/dev-latest` equals the main tip.
4. If dev-release.yml fails:
   - fix it in a PR to main;
   - fetch again and fast-forward dev to the new main tip by hand;
   - check the SHA on both dev and dev-latest again.
5. S5.1 and S5.2 merge only after a green S5.0.

### S5.1: dev-release.yml

- Change the workflow-level concurrency to the group `dev-publish`, with `cancel-in-progress: false`.
- Add the no-regress guard before the tag move:
  - Fetch the dev-latest tag; `ls-remote` returning 0 lines means it does not exist yet.
  - If it exists, differs from GITHUB_SHA, and GITHUB_SHA is its ancestor, print a notice and skip.
- Add `timeout-minutes: 10`.
- There is no workflow_call input.
- The push trigger at :7-9 stays.

### S5.2: dev-sync.yml (new)

Settings:
- Trigger: `on: push: branches: [main]`.
- Permissions: `contents: read` at the top level.
- Workflow-level concurrency: `dev-publish`, `cancel-in-progress: false`. This is the same group as dev-release.yml, with no nesting, so main-driven and direct-dev publishes serialize. Queue semantics are from GitHub's docs, unverified by me.

Job `sync` (contents: write, timeout 5 min, fetch-depth 0):
1. `git fetch origin main`.
2. `out=$(git ls-remote --heads origin refs/heads/dev)`. A non-zero exit fails as "lookup failed". Zero lines means dev is missing: push GITHUB_SHA to dev and go to step 7.
3. Otherwise fetch dev. If dev is not an ancestor of the current origin/main, fail with `::error::dev has commits not on main`.
4. If GITHUB_SHA is an ancestor of dev, there is nothing to push.
5. Else, if dev is an ancestor of GITHUB_SHA:
   - under C3/C4, if `git diff --name-only dev GITHUB_SHA -- .github/workflows` is non-empty, fail with instructions to run `git push origin main:dev`;
   - otherwise push `GITHUB_SHA:refs/heads/dev` without force. A rejection fails the job.
6. Else: unreachable after step 3, so fail.
7. Output `contains=true` when dev now contains GITHUB_SHA.

The sync job is idempotent on a rerun.

Jobs `check` and `publish` (C1/C3 only; under C2/C4 the push trigger publishes):
- `check`: `uses: ./.github/workflows/ci.yml`. It checks out the event ref, which is GITHUB_SHA.
- `publish`: needs `[sync, check]`, runs `if: needs.sync.outputs.contains == 'true'`, has contents: write and a 10 min timeout.
- Publish runs the same steps as dev-release.yml publish for GITHUB_SHA, including the no-regress guard. To avoid drift, both workflows can call a shared `scripts/dev-publish.sh` that takes no inputs and reads GITHUB_SHA.

Tests, on a fork whose default branch contains the candidate:
1. A normal merge: dev, the tag and the release title all show the merge SHA.
2. Diverged: push a commit to dev, then merge to main. Sync fails and nothing is forced.
3. Rerun after an induced publish failure: the publish completes.
4. Three quick merges A, B and C, with CI made to finish out of order: at the end the tag, title and body all show C.
5. Missing dev: it is created and published.

Other callers:
- `--ref dev-latest` users (README.md:31) get a refresh on every main merge.
- Direct pushes to dev block sync until those commits reach main.

## S6: listing media (Choice 5b; blocked on H1 and S0.c)

- `git mv` the three PNGs to assets/screenshots/. assets/ is already in `files` (package.json:16).
- README.md:18: change the paths.
- paseo-plugin.json:6, by branch:
  - M1: the three relative paths, in README order;
  - M1b: https URLs pinned to the next release tag, set in the release PR;
  - M4: `[]`.
- scripts/check-manifest.mjs, which replaces ci.yml:40-41 and keeps the id and requirements.paseo checks:
  - The icon passes the asset rule (copied from 0.18.1 manifest.js:11-19, cited in a comment), is a png, and exists.
  - `media` is an array.
  - Each entry is either an https URL that parses, or an asset path that passes the rule, exists as a file, and lies under a `files` entry.
  - All failures are listed together, then exit 1.
- Unit tests cover `../x.png`, `/abs.png`, a backslash, `http:`, a missing file, a path outside `files`, and a non-string entry.
- Test: CI green. Install with a distinct ID on 0.18.1 and check `paseo plugin ls --json`.

Risk: docs/features/agent-defaults/specs.md:24 tells another feature to save screenshots to docs/screenshots. Flag this to that feature's builder; do not edit it here.

## S7: docs (Choice 6a; merge after S3 and S4)

README.md:28-32, rewritten:
- Changelog rule: one persistent `## [Unreleased]` heading; add a bullet under it for each user-visible change; CI and docs-only PRs are exempt.
- Flow: `npm run release:prepare -- <bump>`, review and merge, then `npm run release:tag -- X`.
- What each exit code means.
- Release notes = changelog section + generated notes (order per S0.a).
- Manual fallback.
- Recovery: never move a stable tag; release the next patch version.

The sentence "dev follows main automatically", plus the C3 manual step if it applies, ships in the S5 PR, not here.

playbooks/roles/builder/instructions.md: add one line asking builders to add a bullet under the existing Unreleased heading for user-visible changes, and never a second heading.

## Order

1. S0, and the H1 decision.
2. S1 and S2, which can start while S0 runs.
3. S3, after S0.a and the fork dry run.
4. S4.
5. S7.
6. S5: S5.0, then S5.1 and S5.2.
7. S6, after H1 and S0.c.
8. Cut the next release with the helper as the live acceptance test.

Each slice is its own PR, with typecheck and CI green. To roll back, revert the slice's PR.

## Risks

- R1 and R7 may force the manual fallback or a PAT.
- H1: listing media may need absolute URLs.
- The 0.17.4 schema is unknown, and a manifest it cannot parse disables the plugin (E2).
- Cover cropping of mixed aspect ratios.
- GitHub concurrency queue semantics are unverified by me. The no-regress guard and the out-of-order test mitigate this.
- `npm version` updating the lockfile root is unverified; the script asserts it and S1 checks it in CI.
- Renovate's handling of the lockfile root is unverified.
- Vitest collecting `.mjs` tests is unverified.
- A stale lock file needs a manual removal.

## Test strategy

- Unit tests (vitest): the parser and the match rules; version arithmetic; release decisions through the command boundary (locks, timeouts, PR and tag reconcile tables); manifest checks.
- New CI checks: lockfile version, changelog section for the current version, full manifest check.
- Integration:
  - the S0 probes, with deadlines and controls;
  - fork dry runs of S3, S4 and S5, including the three-SHA out-of-order test;
  - the first real release end to end.

## Out of scope

- npm publishing, semantic-release, auto-tagging, a PAT or GitHub App.
- client/, server/, shared/ and index.*.
- Options 4(c) and 4(d).
- CHANGELOG in `files`.
- Recapturing screenshots.
- .github/release.yml categories.
- A PR template.
- Editing the agent-defaults spec.
- Branch protection.
- The dev prerelease notes text (dev-release.yml:44).
- Registry submission itself, beyond the H1 probe.

## Not checked or run

- npm run check (no node_modules).
- Any Actions run.
- R1, R2 and R7.
- The 0.17.4 schema.
- Registry behaviour and the gallery with real data.
- Renovate.
- Vitest `.mjs` collection.
- GitHub's documented behaviour for concurrency and workflow_dispatch (docs not fetched).

---

## Plan dispositions

NEEDS-HUMAN (first)

H1 (from #2): how listing media reaches the gallery.
- Verified: the web gallery renders `listingImages(listing)` = `listing.media.filter(pluginMediaKind(n)==='image')`. Listing data comes from the plugin registry. registry.d.ts:35 has `media: string[]`, and registry.js:70 fetches `<registry>/plugins/<id>.json`.
- Verified: `pluginMediaKind` runs `new URL(t)` with no base (in the installed index-06aa0827….js). A bare relative path like `assets/screenshots/x.png` would therefore throw, unless the registry rewrites manifest paths into absolute URLs.
- Verified: the gallery images use `resizeMode:"cover"` inside fixed-aspect frames.
- Unverified: whether this plugin is (or will be) submitted to a registry, and whether the registry turns relative manifest media into absolute URLs.
- Human decides:
  - (a) keep Choice 5(b) (move to assets/ with relative paths) if the S0.c probe shows the registry resolves them;
  - (b) use https URLs pinned to a tag, for example raw.githubusercontent.com/…/v0.2.1/assets/screenshots/…, which the 0.18.1 schema also allows (manifest.js:25);
  - (c) defer media until registry submission.
- S6 stays blocked until this is decided.

ACCEPTED

1. S0.b detector design. Verified ci.yml:4-5 listens only to pushes to main and dev, so the original probe could not tell a suppressed event from one with no eligible workflow.
- The detector workflow now lives on dst itself, with `permissions: contents: write`, and records `${{ github.sha }}`.
- A human-push control is run first.
- Each push is observed by workflow name and full SHA, under a 15-minute deadline.
- The branch table now separates permission rejects, transport errors and inconclusive results.

2. S0.c observed the wrong source. Verified:
- listPlugins reads the manifest from the configured source path (index.js:188-193).
- A directory install whose ID is already configured is rejected (index.js:229-231).
- The gallery renders registry listing media with cover framing.

Changes:
- Use a distinct `--id` or an isolated daemon.
- Probe the registry listing tied to the candidate commit.
- Require three identifiable images to render.
- A client that is unavailable, or a listing revision that was not tested, counts as inconclusive, and the outcome is stop, never M4.
- Also raised H1.

3. S5 retry after a partial success. Verified dev-release.yml:22-24 and 30-49: the publish needs CI first, and the tag move and the release edit are separate steps.
- The sync job is now idempotent. Publish runs whenever dev contains GITHUB_SHA after the sync step, not only when this run pushed.
- A missing dev is detected with `git ls-remote --heads origin refs/heads/dev`: exit 0 with zero lines means missing, one line gives the tip, a non-zero exit fails the job. There is no fetch of a ref that may not exist.

4. S5 concurrency overstated. Verified that the tag push in dev-release.yml:30-35 is unconditional and forced.
- The job-level group and stale-skip design is dropped.
- dev-sync.yml and dev-release.yml now share workflow-level concurrency `dev-publish` with no nesting: dev-sync no longer calls dev-release.yml.
- A no-regress guard skips only when the current dev-latest is a strict descendant of the candidate.
- A three-SHA out-of-order test is added that asserts the final tag, title and body.
- The GitHub queue semantics (one pending run per group, the newest replaces older pending runs) are cited from the docs, not verified by me. The risk entry is kept.

5. `tag` could publish a different release from the one approved. release.yml:24-37 checks only version equality and ancestry.
- `release:tag -- X` now requires X.
- It resolves the merge commit of the merged PR with head release/vX and base main.
- It checks package.json at that commit equals X, and tags that commit, not the main tip.
- If gh is unavailable, the SHA must be passed explicitly with `--commit <sha>`.

6. Stable tags were reassigned. README.md:30-32 advertises stable tags. managed-source.js:126-137 and 442-467 resolve a ref to a commit and check it out.
- Recovery is now: leave the failed tag, add a CHANGELOG note, release the next patch version.
- The verify job's error message says this.
- S7 documents it.

7. Overlapping operations and tag push timeouts.
- A lock file is created with `fs.openSync(path,'wx')` in `git rev-parse --git-common-dir`, so it is shared across worktrees. It is released on exit, and a stale lock needs a manual removal that the error message explains.
- On a tag retry: if the local tag exists, compare its object with `git ls-remote origin refs/tags/vX`. If both match, report done. If the remote is absent, push. If they differ, stop.
- These cases are tested through a command boundary with an injected runner.

8. A dispatch workflow on a probe branch cannot run, because workflow_dispatch needs the file on the default branch (GitHub docs, not verified by me). release.yml:6-8 only matches numeric tags.
- S0.a step 4 and the S3 dry run now run on a fork whose default branch holds the candidate workflow.
- A known PR is merged between two numeric tags, and the generated text is compared for the same range.

9. S0.c steps 4-6. Verified that the git installer clones with `--no-checkout` and then checks out the full commit (managed-source.js:126-137, 397-410, 442-444). package.json:5-17 excludes tests/.
- The manifest is restored to the three intended paths before probe/media is pushed.
- The installed revision and manifest are recorded.
- tests/profiles.test.ts is the control for a `files` filter.
- For 0.17.4, the exact candidate manifest is parsed with that version's schema in a scratch dir. Otherwise the result is recorded as unknown, which maps to M3.

10. S5 conflated a stale main run with a direct dev advance.
- Sync now fetches the current origin/main.
- If dev is not an ancestor of origin/main, it fails as diverged.
- Only after that does it compare against GITHUB_SHA.
- The fork test now specifies that the fork's default branch already contains the candidate.

11. The reusable `sha` input. Verified that ci.yml:14-20 checks out the event ref.
- The workflow_call input is removed. dev-sync's own check job (`uses: ci.yml`) and its publish both use GITHUB_SHA, which is the main commit pushed to dev.
- No input is interpolated into shell.

12. The gh fallback treated every error as success.
- The repo is resolved from the origin URL before any change; if parsing fails, the script stops before mutating.
- After a gh failure, `gh pr list --head release/vX --base main --state all --json number,url,state` is checked: 0 PRs means exit 3 "open by hand" with the compare URL, 1 means report it and exit 0, several means exit 4 with no action.
- The commit uses `--no-verify` only if a flag is passed. Otherwise hooks run under a 120 s timeout, and `GIT_TERMINAL_PROMPT=0` is set.
- Distinct exit codes are documented.

13. S5.0 recovery.
- Added: after a fix merges to main, fetch again, fast-forward dev to the new main tip by hand, and verify the SHA on both dev and dev-latest.
- E5 is reworded: "no dev-latest release exists", not "never ran".

15 (partly). The plan had no step that cites the release-branch ancestry rationale, so there is nothing to change. The parts I verified: f7a6c65 is an ancestor of 1f04ac3, release.yml:34 uses that check, and first-parent history includes direct commits 8aebb9f and 845750c. S2 already backfills from release bodies, and the plan now states why.

ACCEPTED IN PART

14. Accepted:
- The README Releases section is README.md:28-32, not :33-37 (my error).
- There is one persistent `## [Unreleased]` heading with bullets under it; it is never added a second time.
- A bullet is required for user-visible changes; CI and docs-only PRs are exempt.
- The release PR moves the bullets into the version section and leaves Unreleased empty.
- The dev-sync docs ship with S5, not S7.

Rejected: none.

REJECTED

15 as a plan defect. The ancestry claim it disputes belongs to the design's Choice 2(d) rationale, not to any step in this plan. Its backfill point is already met by S2 (E7).
