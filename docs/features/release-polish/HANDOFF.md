# Release polish: handoff

State on 2026-12-03. Read [README.md](README.md) for the feature, [specs.md](specs.md) for what was built and [probes.md](probes.md) for what was measured.

## Where things are

- **Release polish S1 to S7 is merged** and v0.2.1 is released (stable release, `release:prepare` and `release:tag` used end to end). `dev` follows `main` automatically, and `dev-latest` is a public prerelease.
- **Registry:** the Paseo plugin registry still lists v0.1.1. The update is submitted: issue [getpaseo/plugins#4159](https://github.com/getpaseo/plugins/issues/4159) and the bot's review PR [#4160](https://github.com/getpaseo/plugins/pull/4160). Nothing more to do until their reviewer acts. After every later stable release run `npm run release:registry -- <release merge sha>` and submit the same way (a new submission issue with the tag as the source, as #4159 did).
- **Live install (S6-4):** checked by reading the dev copy already installed on the daemon (`paseo-multi-profile-dev`, commit `affec3a`). The original `paseo-multi-profile` is **disabled** on the daemon, which looks like a leftover of a live test.

| Slice | PR |
|---|---|
| S1 lockfile check, S2 changelog, S4 release helper | #18, #19, #20 |
| S3 notes from the changelog | #22 |
| S5.1 guarded dev publisher, S5.2 dev sync | #23, #26, plus the draft fix #27 |
| S6 screenshots in the manifest, S6.1 registry command | #24, #28 |
| S7 README | #29 |
| Probes and the rule change H6 | #21 |
| Release 0.2.1 | #31 (changelog entries), #32 |

## Open: adversarial review of v0.2.0..v0.2.1

A Codex review (`gpt-6.2-astra`) ran on 2026-12-03 against tag v0.2.1. The rule for this repo is that no PR is merged until such a review has run and been triaged with the owner. The 14 findings below were reproduced locally where possible, and **none is fixed yet**. Severity is the reviewer's, with a note where the real risk is lower here.

| # | Where | Issue | Notes |
|---|---|---|---|
| 1 | `release-commands.mjs` pushes | `push.followTags=true` makes `prepare` also push reachable tags | Reproduced. Reviewer says blocker. Not set on this machine, so hardening: add `--no-follow-tags`. |
| 2 | `release-commands.mjs` | `git push origin` honours `remote.origin.pushurl`, so the repo checked can differ from the repo written | Not set here. Check `git remote get-url --push origin`. |
| 3 | `dev-sync.yml` | CI for commit A can authorize publishing a newer commit B | Reproduced by reading. Run CI on the sync's target commit. |
| 4 | `dev-release.yml`, `dev-sync.yml` | Manual dispatch from a feature branch publishes that branch as `dev-latest` | Add a ref guard. |
| 5 | scripts and workflows | `origin/main` is ambiguous if a local branch or tag has that name | Reproduced. Use `refs/remotes/origin/main`. |
| 6 | concurrency group | A rerun of an older dev-release run can drop a pending dev sync | Next merge to `main` repairs it. |
| 7 | `prepare` | Release branch push is not "create only" | Use a lease that requires the branch to be absent. |
| 8 | `dev-sync.yml` messages | Printed recovery pushes the operator's `origin/main`, which may be stale | Print the inspected sha and a `git fetch`. |
| 9 | `release-core.mjs` | Owner name compared case-sensitively | Reproduced. Compare lowercase. |
| 10 | `changelog.mjs` | A `##` line inside a code fence truncates the notes | Reproduced. Track fences. |
| 11 | `registry-listing.mjs` | `%` in a screenshot name is not encoded in the URL | Reproduced. |
| 12 | `release-commands.mjs` registry | A tag object sha is accepted as a commit sha | Reproduced. Peel and compare. |
| 13 | `changelog.mjs` | Version components above 2^53 do not increment | Reproduced. Reject them. |
| 14 | `build-feature.yaml` | `rework.md` is never cleared, so later builds treat it as current | Scope it to the run. |

The reviewer also saw one test fail (`maps child results`, empty stdout from a child process) in its sandbox only. It passes locally and in CI.

## Rules and cautions

- Act as `bearyjd`: `GH_TOKEN=$(gh auth token --user bearyjd)`. The active `gh` account has changed on its own before, and `thursday6790` only has read access.
- No merge without a triaged adversarial review (see above).
- Do not run `paseo run --cwd` expecting a separate checkout: it ignores `--cwd` and uses the caller's workspace. Use `--new-workspace worktree --worktree-mode branch-off --base <ref>`.
- Another session works in the shared worktree for this feature (the playbooks and `paseo.json` files, merged in #25). The main checkout `/home/user/workspace/paseo-multi-profile` is behind `origin/main` and has uncommitted edits to `client/` and `shared/profiles.ts`. Neither is part of this work.
- GitHub Actions queues can be slow. Never let a script merge or tag just because a watch timed out.

## Housekeeping still to do

- Delete the private scratch repo `bearyjd/paseo-multi-profile-probe` (the token cannot; use its settings page).
- Remove the review worktree and branch `review-v0-2-1` and the review agent once the findings are triaged.
- The Dependency Dashboard (#8) is untouched; its actions update was done by hand in #17.
