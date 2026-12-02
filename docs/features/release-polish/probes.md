# Release polish: probe results

Run on 2026-11-30 (UTC). Specs: [specs.md](specs.md#s0-probes-human-run-gated-nothing-merges). The human asked the agent to run them. Below, a "human" push or merge means one the agent made with the repository owner's token, as opposed to a workflow's own token.

Live probes ran in a private scratch repository, `bearyjd/paseo-multi-profile-probe`, because GitHub does not fork a repository into its owner's account. Its `main` started at the S4 candidate (`fac7472`) plus three probe workflows (`00f510c`). Default workflow permissions there are `read`. Releases, tags and probe branches were deleted afterwards. The repository and its run history remain until a human deletes it.

| Probe | Result | Selects |
|---|---|---|
| S0.a | **B1** | S3: hand-written notes come first |
| S0.b | **C1**, (i) allowed, (ii) allowed (rule amended, see below) | S5.2 path A |
| S0.c | **M1** | S6: `requirements.paseo` stays `>=0.17.4` |

## S0.a: order of combined release notes

- Tags: `vprobe-1.0.0` = `00f510c54faf2a20a29da8dd6aac7bd3d76d6678`, `vprobe-1.0.1` = `bc576aaea66bedc7265638f45029c33d940924bf` (the merge of a PR titled `PROBE-PR`).
- Run 46340342607 (`workflow_dispatch`), success. Runner gh 2.105.0.
- Command: `gh release create vprobe-1.0.1 --notes-file probe-notes.md --generate-notes --notes-start-tag vprobe-1.0.0 --verify-tag`.
- Body: `PROBE-HUMAN`, then "What's Changed" listing `PROBE-PR`, "New Contributors", and the "Full Changelog" compare link.

Change from the spec: the child commit is a merged PR, so the generated list had an entry to show.

## S0.b: pushes made with GITHUB_TOKEN

The probes used `actions/checkout@v7`, matching the workflows after #17, not `@v4`.

Control: human pushes `3c6bed7` and `dc1e949` to `probe/r1-dst` each started `probe-dst` within seconds (runs 46340554661 and 46340555846, success), and each `probe-r1-fired-<sha>` tag appeared.

Every bot push below exited 0, and the repository activity log names `github-actions[bot]` as its actor. At 02:41:51Z, more than 16 minutes after the last push, none had a `probe-dst` or `Dev release` run or a fired tag.

| Push | Ref | Commit | Target already on `main` | `probe-src` run | Accepted | Run started by it |
|---|---|---|---|---|---|---|
| 1: fast-forward, no workflow change | `probe/r1-dst` | `3bbcfc4` | no | 46340586798 | yes | none |
| 2: fast-forward, workflow change | `probe/r1-dst` | `202fba7` | no | 46340627580 | yes | none |
| (i) create `dev`, workflows differ from `main` | `dev` | `7571233` | no | 46340657594 | yes | none |
| extra: create `dev` at the `main` tip | `dev` | `b42c3b7` | yes | 46340705282 | yes | none |
| (ii) fast-forward `dev` across a workflow change | `dev` | `82d7862` | yes | 46340736550 | yes | none |
| (ii) the same, target off `main` | `dev` | `981a095` | no | 46340769010 | yes | none |

Apart from the dispatched `probe-src` runs, which report `main`'s tip as their commit, the only runs on any of these commits were the `CI` runs started by the human pushes to `main`.

Limit: every pushed commit already existed in the repository (a human had pushed it to `main` or a staging branch). That matches `dev` sync, which only moves `dev` to commits on `main`. It does not show that a workflow token can upload new workflow content.

### Verdict

The spec, as first written, said a successful push whose detector run is absent after 15 minutes is Inconclusive. In rows C1 and C3 of the plan, that absence is the expected outcome ("ok-silent"). Neither row could be selected, so this run was Inconclusive under that rule, which meant path B.

On 2026-12-01 the human amended the rule ([H6](specs.md#resolved-questions)): after a passing control, absence counts as silent. The observations are then row **C1** (both pushes silent, workflow change accepted), with (i) allowed and (ii) allowed. That is a clean pass and selects path A, with a publish job in `dev-sync.yml`.

## S0.c: manifest media on 0.17.4

- Candidate: `paseo-plugin.json` from `main` (`89cfc64`) with `media` filled, plus the three screenshots under `assets/screenshots/`.
- Server 0.17.4 installed from npm with `--ignore-scripts`; 0.18.1 is the installed copy. Each was asked to `readPluginManifest` the candidate.

| Variant | 0.17.4 | 0.18.1 |
|---|---|---|
| M1: relative paths | ACCEPT, media kept | ACCEPT, media kept |
| M1b: https URLs | ACCEPT, media kept | ACCEPT, media kept |
| Control: `../x.png` | REJECT | REJECT |
| Control: `5` | REJECT | REJECT |
| Control: `assets/missing.png` | ACCEPT | ACCEPT |

Neither version checks that a media file exists, so S6's manifest check is what catches a missing one. This probe covers manifest parsing only, not how a gallery renders the images.

## S4 fork checks

Run in the same scratch repository with real `gh` 2.46.0.

- **S4-2: pass.** `release:prepare -- patch` opened PR #4 changing exactly `CHANGELOG.md`, `package.json` and `package-lock.json`. After the merge (`f979c26`), `release:tag -- 0.2.1` exited 0 and pushed an annotated tag peeling to the merge commit. A rerun reported `already on origin`.
- **S4-3: pass.** With local `v9.9.9` at `b42c3b7` and origin's at `f979c26`, `release:tag -- 9.9.9 --commit b42c3b7…` exited 7 and left origin's tag unchanged.
- Also seen: prepare off `main` exited 1; prepare with the release branch present exited 1; tag before the merge exited 6.
- The `v0.2.1` tag started `release.yml` (run 46340418562): `check`, `verify` and `publish` succeeded on the v7 actions. `dev-release.yml` has still not run on v7.

## S6.1 step 1: how a listing reaches the registry

Read on 2026-12-01 from `@getpaseo/protocol` 0.18.1 (`plugin-registry.js`), the public index at `https://plugins.paseo.sh/index.json`, and the README of `getpaseo/plugins` (the registry repository).

- The default registry is `https://plugins.paseo.sh`, generated from `getpaseo/plugins`. Each plugin is a record, `plugins/<owner>/<slug>.json`, that pins a Git commit or an npm artifact. A maintainer reviews every change.
- **This plugin is already listed** as `bearyjd/paseo-multi-profile`. Its record pins v0.1.1 (`588a8c1`) and has a `listing.media` override with three raw URLs pinned to `3a7be9c`. Those URLs name a commit, so moving the screenshots in S6 does not break them.
- **Git updates are manual.** Until someone updates the pin, registry installs stay on that commit: a new release does not reach registry users by itself. The README names two ways: open a new submission issue with the reference, or propose a new commit in the existing record by pull request.
- The registry resolves relative manifest `media` to URLs for the pinned commit, and a record's `listing.media` overrides the manifest per field.
- There is no submission API. Submitting means a pull request or issue on a repository this project does not own.

**Branch taken: print-only.** `npm run release:registry -- <sha>` prints the record fields to set (`id`, `artifact`, `repository`, `listing.media`) and the line `release: submit this listing by hand: ...`. `--submit` is rejected. An automatic submission would open a pull request on someone else's repository, so it is left to a person.

Differences from the spec's sketch: the printed object carries the pins, because the update is a change of the pinned commit, and the id is the registry id (`<owner>/<manifest id>`). Because the pin only moves when someone updates it, the step belongs after every stable release, not only after one that changes the screenshots.
