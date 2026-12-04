# Release polish: final build specs (reconciled)

Source: the reconciled plan (choices 1c, 2a, 3b, 4b, 5b, 6a; Q1–Q6 at their defaults) plus the critique dispositions, plus the human's answers to H1–H5 (see "Resolved questions"). Where this file and plan.md differ, this file wins. Each slice is one PR to main. Nothing in S0 merges.

Slice order: S0 → S1 → S2 → S3 → S4 → S5.1 → S5.0 → S5.2 → S6 → S6.1 → S7.

## Rollback and forward recovery

Reverting a slice PR undoes only code. Published state needs forward recovery:
- **A bad stable release vX:** never move the tag. Edit the notes with `gh release edit vX --notes-file <f>`, or release vX+1 patch. Delete a release only if nobody can have installed it yet, and record that in the PR.
- **dev / dev-latest:** fix forward. Run `gh workflow run dev-sync.yml --repo bearyjd/paseo-multi-profile --ref main` after the fix merges.
- **The S5.0 fast-forward:** this cannot be undone safely. dev only ever moves forward to main.
- **The registry listing:** prepared by `npm run release:registry` (S6.1). The listing points at commit-pinned raw URLs, so a bad listing is fixed forward by running S6.1 again at a later main sha (and resubmitting, if the listing is submitted by hand). Nothing in this spec deletes a registry entry.

## 0. Evidence I opened myself (current tree)

**Workflows**
- release.yml:
  - tag trigger :8;
  - verify job :17-37 (steps start :19; version check :24-30; main ancestry :32-37);
  - publish needs :40; shallow checkout :45;
  - `gh release create --generate-notes --verify-tag` :51-54.
- dev-release.yml:
  - push-to-dev trigger :7-9;
  - concurrency group `dev-release`, `cancel-in-progress: false` :11-13;
  - shallow checkout :28;
  - forced tag move :30-35;
  - version in the title :41-43;
  - notes containing `${GITHUB_SHA}` :44;
  - create-or-edit :45-49.
- ci.yml:
  - push to main and dev :4-5; pull_request :6; workflow_call :7 (so release.yml:15 and dev-release.yml:19 run every CI step);
  - Node 22 :20; `npm ci` :24; manifest sanity :40-41.

**Package and manifest files**
- package.json: version 0.2.0 at :4; `files` :5-17 (includes `assets/` at :16; no docs/, scripts/ or CHANGELOG.md); scripts :18-22; vitest ^5.1.2 at :30.
- package-lock.json: "0.0.0" at :3 and :9.
- paseo-plugin.json: icon :5; `"media": []` :6; paseo `>=0.17.4` :8.
- README.md: screenshots :16-18; Releases :28-32.
- playbooks/roles/builder/instructions.md: the bullet list :6-15.

**Installed Paseo 0.18.1** (plugins dir under ~/.local/npm/lib/node_modules/@getpaseo/cli/node_modules/@getpaseo/server/dist/server/server/plugins/)
- manifest.js:
  - asset-path rule :11-19;
  - icon must be PNG :24;
  - media is an array of asset path or https URL :25;
  - requirements `.strict()` :27;
  - root z.object is non-strict :20;
  - parse :35, validatePluginRequirements :36.
- index.js:188-194: listPlugins copies manifest media; a parse failure gives null, so name, description, icon and media all disappear.
- managed-source.js:398-406 and :435-440: remote credentials and git errors are redacted.
- managed-source/registry.js:59-63: the registry document is parsed with PublishedPluginDetailSchema.
- @getpaseo/protocol/dist/plugin-registry.js:
  - :45 `media: z.array(z.string().url())` (absolute URLs only);
  - :43 `icon: z.string().url().optional()`;
  - :54-55 `new URL(url)` per entry.

**Live, read-only**
- gh 2.46.0:
  - `pr list` default limit is 30, with flags `-R/--repo` and JSON fields headRepositoryOwner, isCrossRepository, headRefOid, mergeCommit and state;
  - `release create` has `--notes-start-tag`.
- Merged PR #14 has headRefName release/v0.2.0, mergeCommit 1f04ac3, isCrossRepository false.
- The v0.2.0 release body lists PRs #1, #9, #10, #11, #13, #12 ("Add roadmap-feature and build-feature playbooks") and #14, and contains @handles.

**Not reopened**
The planner's web-ui gallery citations. This feature's plan is not on disk.

## 1. Exit codes for scripts/release.mjs

| Code | Meaning | Changed? |
|---|---|---|
| 0 | done or already done | maybe |
| 1 | usage, validation or precondition failure | no |
| 2 | failed after mutation; done-steps and undo printed | yes |
| 3 | PR not confirmed; open it by hand (compare URL printed) | branch pushed |
| 4 | ambiguous: several PRs match | no further change |
| 5 | lock held | no |
| 6 | no merged release PR; pass --commit | no |
| 7 | tag exists at another commit | no |
| 8 | `registry`: a listing media URL did not return HTTP 200 with `content-type: image/png` (S6.1) | no |
| 9 | `registry --submit`: submission not confirmed; the listing JSON is printed for submitting by hand (S6.1) | maybe (see S6.1) |

Codes 0–7 keep their meanings. For the `registry` subcommand, 0 means the listing was printed (or submitted and confirmed), and 1 is its usage, validation and precondition failure.

Error format:
- Every error is one stderr line: `release: <reason>`.
- Every string printed from a URL or from child stderr goes through `redact()` (§S4) first.

---

## S0: probes (human-run, gated, nothing merges)

General rules:
- Record every probe by exact ref and SHA.
- Query runs by SHA: `gh run list --repo <fork> --commit <sha> --json databaseId,event,conclusion,headSha`.
- Wait at most 15 minutes. A run that is absent after 15 minutes is **Inconclusive**, never a negative row. The one exception is a bot push in S0.b after a passing control (H6).
- Any observed combination that is not a row of a table is Inconclusive.
- Precedence when rows overlap: Inconclusive > fail rows > success rows.
- Inconclusive blocks the dependent slice, with two exceptions (Resolved questions H2 and H5):
  - an Inconclusive S0.b selects S5.2 path B (manual catch-up of dev; dev-sync.yml is held back);
  - an Inconclusive S0.c selects the S6 branch that raises `requirements.paseo` to 0.18.1.
- Cleanup: delete the `probe/*` branches, the `vprobe-*` and `probe-r1-fired-*` tags, and the fork releases.

**S0.a (notes order; gates S3)**
The probe is self-contained and needs no S2 files. On the fork:
1. Commit `probe-notes.md` containing `PROBE-HUMAN` on a scratch branch.
2. Tag `vprobe-1.0.0`, then a child commit tagged `vprobe-1.0.1`.
3. Run a workflow_dispatch probe job: `gh --version`, then `gh release create vprobe-1.0.1 --notes-file probe-notes.md --generate-notes --notes-start-tag vprobe-1.0.0 --verify-tag`.

Outcome rows:
- **B1:** the body has PROBE-HUMAN first, then the generated list.
- **B2:** the generated list first, then PROBE-HUMAN.
- **B3:** only one of the two appears.
- **B4:** the command errors.
- Record the runner's gh version.

**S0.b (R1/R7, bot-token push semantics; selects S5.2 path A or B)**
The planner's tables C1–C4 apply, with these additions:
- The probe-dst workflow uses `actions/checkout@v4` with the default token and pushes tag `probe-r1-fired-<full sha>`.
- Push 2 must be built on the destination SHA accepted from push 1. Record both SHAs.
- **ok-silent (H6):** if the control passed, "push succeeded and the detector run is absent after 15 minutes" is the observed row **ok-silent**. If the control did not pass, it is Inconclusive.
- "Detector completed with failure before its tag step" is Inconclusive.
- "Success, then a transport error twice" is Inconclusive.
- Only fully observed rows select C1 or C3.
- Probe separately:
  - (i) bot creating a missing `dev` ref at a commit whose workflows differ from main's default;
  - (ii) bot fast-forwarding an existing dev across a workflow-file change.
  - Record each as allowed, rejected or Inconclusive.
- A **clean pass** means one fully observed C row and a fully observed allowed/rejected for both (i) and (ii), with no Inconclusive. A clean pass selects S5.2 path A; anything else selects path B until a later S0.b re-run passes cleanly.

**S0.c (0.17.4 whole-manifest acceptance; selects the S6 `requirements.paseo` branch)**
1. `mkdir /tmp/p0174-pkg && cd /tmp/p0174-pkg && npm init -y && npm install --ignore-scripts @getpaseo/server@0.17.4`.
2. In a separate dir `/tmp/p0174-run`, write `check.mjs`. It imports `/tmp/p0174-pkg/node_modules/@getpaseo/server/dist/server/server/plugins/manifest.js` by absolute path and calls `readPluginManifest(process.argv[2])`. It prints `ACCEPT <JSON of media>` or `REJECT <message>`.
3. For each candidate dir (M1 relative paths, M1b https URLs; no `[]` variant, since `[]` is never shipped), copy the exact candidate paseo-plugin.json plus assets/ into it and run `node /tmp/p0174-run/check.mjs <dir>`.
4. If readPluginManifest does not exist in 0.17.4, the result is Inconclusive.
5. Repeat on 0.18.1 using the installed path from §0.
6. Only for M2 or M3: find the first accepting version. List the published versions between 0.17.4 and 0.18.1 with `npm view @getpaseo/server versions --json`, and repeat steps 1–3 for each in ascending order (a fresh `/tmp/p<version>-pkg` each). The lowest version that ACCEPTs the relative variant with media preserved is **V_min**. Record every version tried and its output line.

Outcome rows:
- **M1:** both versions ACCEPT the relative variant with media preserved.
- **M1s:** 0.17.4 ACCEPTs but media is stripped (unknown key). This is allowed: the manifest stays valid and 0.17.4 shows no media.
- **M2:** 0.17.4 REJECTs with a message mentioning media.
- **M3:** REJECT for another reason (for example requirements).
- **M4:** no variant is acceptable on 0.17.4 (and step 6 was not run or found no V_min).
- Inconclusive otherwise.
- Every row except M1 and M1s raises `requirements.paseo` in S6 (H2). Shipping `media: []` is not an outcome.

Acceptance S0-1: each probe has exactly one row recorded, with the observed values (SHAs, the run IDs, output lines, and V_min if found). Each Inconclusive is named, together with the slice it blocks or the fallback path it selects.

---

## S1: lockfile version sync

Files:
- package-lock.json: :3 and :9 change from "0.0.0" to "0.2.0". Change only those two values, and do not run npm install.
- ci.yml: insert after :41 a step `Lockfile version matches`:

```
node -e 'const p=require("./package.json").version;const l=require("./package-lock.json");const a=l.version,b=(l.packages&&l.packages[""]||{}).version;if(p!==a||p!==b){console.log(`::error::Version mismatch: package.json=${p} package-lock.json version=${a} packages[""].version=${b}. Run node scripts/release.mjs or fix both files.`);process.exit(1)}'
```

Behaviour:
- A missing `packages[""]` gives `undefined`, and the step fails.
- A missing lockfile makes require throw, and the step fails (npm ci at :24 would already have failed).

Acceptance:
- **S1-1:** PR CI is green, and the step "Lockfile version matches" passed.
- **S1-2:** set package-lock.json:9 to `0.0.1` and run the snippet. It exits 1, and stdout contains `package.json=0.2.0 package-lock.json version=0.2.0 packages[""].version=0.0.1`. Revert the edit.
- **S1-3:** `npm ci` exits 0.
- **S1-4 (deferred):** the next Renovate PR passes this step. If it fails, fix it in that PR and do not weaken the check.

---

## S2: CHANGELOG.md, parser and lint

### CHANGELOG.md

New file at the repo root. It is not added to `files`.

```
# Changelog

All notable user-visible changes. Format: Keep a Changelog. Versions: semver.

## [Unreleased]

## [0.2.0] - 2026-11-28

- Releases are automated: stable releases from v* tags, plus a rolling dev-latest prerelease.
- Profile edits are safe when several clients edit at once.
- Screenshots added to the README.
- CI runs on the dev branch; Renovate configured.
- Roadmap-feature and build-feature playbooks added.

## [0.1.1] - 2026-11-28

<v0.1.1 body, ## demoted to ###>

## [0.1.0] - 2026-11-27

<v0.1.0 body, ## demoted to ###>

[Unreleased]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/bearyjd/paseo-multi-profile/releases/tag/v0.1.0
```

Rules:
- Copy the bodies from `gh release view vX --repo bearyjd/paseo-multi-profile --json body`.
- Remove every @handle and every `by @x` clause.
- Every v0.2.0 PR title is covered by a bullet (check against PRs #1, #9, #10, #11, #12, #13; #14 is the release itself).

### scripts/lib/changelog.mjs (pure ESM, no I/O)

Types:
- `Section = {version, heading, body, start, end}`: 0-based lines, `end` exclusive.
- `ChangelogError extends Error`, with `code` one of NO_SECTION, DUPLICATE_SECTION, EMPTY_SECTION, BAD_VERSION, BAD_BUMP, NOT_GREATER, ROLL_PRECONDITION, STRUCTURE.

Parsing:
- Normalize `\r\n` to `\n`. Set `eol = text.includes('\r\n') ? '\r\n' : '\n'`.
- Heading regex: `^## \[${escapeRegExp(v)}\]( |$)`. Unreleased: `^## \[Unreleased\]( |$)`.
- **Footer:** the maximal trailing run of lines, at the end of the file, that are blank or match `^\[[^\]]+\]:\s`.
- **Section body:** the lines after the heading, up to the next `^## ` line or the start of the footer, whichever comes first, trimmed of blank lines. A link-definition line inside a section that is followed by more content stays in the body.
- **Empty:** every body line is blank or matches `^### `.
- `isVersion`: `^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$`.

Functions:
- `findSection(text, v)`:
  - bad version → BAD_VERSION;
  - 0 matches → NO_SECTION, `no section "## [<v>]" in CHANGELOG.md`;
  - more than 1 → DUPLICATE_SECTION, `duplicate section "## [<v>]" (<n> headings)`;
  - empty → EMPTY_SECTION, `section "## [<v>]" is empty`;
  - otherwise the Section.
- `unreleasedBody(text)`: 0 matches → NO_SECTION; more than 1 → DUPLICATE_SECTION; otherwise the body, or `''`.
- `lint(text) -> string[]`. Each problem is one string:
  - `expected exactly one "## [Unreleased]" heading, found <n>`;
  - `duplicate section "## [<v>]"`;
  - `duplicate link definition "[<label>]"` (labels compared case-insensitively, as CommonMark does);
  - `heading "<line>" is not "## [x.y.z] - YYYY-MM-DD"`, for any `^## \[` line other than Unreleased that does not match `^## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$`.
- `rollUnreleased(text, version, date, repoUrl)`:
  - Preconditions: lint returns []; 0 headings for version; Unreleased is non-empty; date matches `^\d{4}-\d{2}-\d{2}$`. Otherwise ROLL_PRECONDITION with the reason.
  - Output: `## [Unreleased]`, a blank line, `## [<version>] - <date>`, then the old body.
  - Previous version: the highest `## [x.y.z]` below version.
  - Replace the `^\[Unreleased\]:` line with `[Unreleased]: <repoUrl>/compare/v<version>...HEAD`, or append it to the footer if absent.
  - Insert `[<version>]: <repoUrl>/compare/v<prev>...v<version>` directly after it. With no prev, use `<repoUrl>/releases/tag/v<version>`.
  - Keep the eol. The result must pass lint; otherwise ROLL_PRECONDITION.
- `nextVersion(current, arg)`:
  - patch, minor and major follow semver;
  - an explicit x.y.z must be strictly greater, else NOT_GREATER `<arg> is not greater than <current>`;
  - anything else → BAD_BUMP `bump must be patch, minor, major or x.y.z`;
  - a bad current → BAD_VERSION.

### scripts/release.mjs: `notes` and `lint` subcommands

- `notes <tag>`:
  - the tag must be `v` + isVersion, else exit 1 `release: bad tag <tag>`;
  - a missing CHANGELOG.md → exit 1 `release: CHANGELOG.md not found`;
  - prints `body + '\n'` and exits 0;
  - a ChangelogError → exit 1 `release: <message>`;
  - takes no lock.
- `lint`:
  - prints each problem as `release: CHANGELOG.md: <problem>`;
  - exits 1 if there are any problems, else 0.
- Unknown subcommand: exit 1 with the usage text `usage: release.mjs notes <vX.Y.Z> | lint | prepare <patch|minor|major|X.Y.Z> | tag <X.Y.Z> [--commit <sha>]`.

### tests/release.test.mjs (vitest)

The table from the draft, plus the rows below. All other rows are kept as in the draft:

| Name | Input | Expected |
|---|---|---|
| `findSection 0 matches` | no `## [1.0.0]` | NO_SECTION |
| `findSection 1 match` | skeleton, 0.2.0 | body starts `- Releases are automated` and contains `playbooks` |
| `findSection duplicate` | two `## [0.2.0]` | DUPLICATE_SECTION |
| `findSection prefix trap` | only `## [0.2.0-x]` | NO_SECTION for 0.2.0 |
| `findSection empty` | `## [1.0.0]\n\n### Added\n\n## [0.9.0]` | EMPTY_SECTION |
| `findSection CRLF` | skeleton, CRLF | same body as the LF case |
| `last section stops at footer` | 0.1.0 | body has no `[Unreleased]:` |
| `inline link def keeps later bullets` | `## [1.0.0] - 2026-01-01\n\n- a\n[x]: https://e\n- b\n\n[Unreleased]: …` | body contains `- a`, `[x]: https://e` and `- b` |
| `unreleasedBody empty` | skeleton | `''` |
| `lint ok` | skeleton | [] |
| `lint two Unreleased` | 2 headings | 1 problem `found 2` |
| `lint duplicate link def` | `[0.2.0]:` twice | 1 problem |
| `rollUnreleased happy` | skeleton + `- x` + `- y`, 0.3.0, 2026-12-01 | contains `## [Unreleased]\n\n## [0.3.0] - 2026-12-01\n\n- x\n- y`, the compare links, and lint gives [] |
| `rollUnreleased preconditions` | empty Unreleased; existing 0.3.0; two Unreleased; duplicate link def | ROLL_PRECONDITION |
| `rollUnreleased CRLF preserved` | CRLF | no bare `\n` |
| `nextVersion` | as in the draft | as in the draft |

Check **S2-0:** `npx vitest list` shows tests/release.test.mjs. If it does not, add `vitest.config.ts` with `include: ['tests/**/*.test.{ts,mjs}']` and re-check that profiles.test.ts is still listed.

### ci.yml, after the S1 step

```
      - name: Changelog structure and current-version notes
        run: |
          node scripts/release.mjs lint
          node scripts/release.mjs notes "v$(node -p "require('./package.json').version")" > /dev/null
```

### Acceptance

- **S2-1:** `npm run check` exits 0, and every test above passes.
- **S2-2:** `node scripts/release.mjs notes v0.2.0` exits 0 and prints only the 0.2.0 bullets.
- **S2-3:** `notes v9.9.9` exits 1 with stderr `release: no section "## [9.9.9]" in CHANGELOG.md`.
- **S2-4:** `notes 0.2.0` exits 1 with `release: bad tag 0.2.0`.
- **S2-5:** PR CI is green, including the new step.
- **S2-6:** `grep -n '@' CHANGELOG.md` prints nothing.
- **S2-7:** `node scripts/release.mjs lint` exits 0 on the skeleton. With a second `## [Unreleased]` added it exits 1 and prints the `found 2` line.

---

## S3: stable notes from the changelog (needs the S0.a result and S2)

release.yml changes:
- verify job: add `timeout-minutes: 10` after :18. After :37 add:

```
      - name: Changelog section exists
        run: |
          if ! node scripts/release.mjs notes "${GITHUB_REF_NAME}" > /dev/null; then
            echo "::error::CHANGELOG.md has no non-empty section for ${GITHUB_REF_NAME}. Do not move this tag. Add the section and release the next patch version."
            exit 1
          fi
```

- publish job: add `timeout-minutes: 10` after :41.
- Replace :47-54 with a step `Create GitHub Release`, using `env GH_TOKEN: ${{ github.token }}` and `shell: bash`:

```
set -euo pipefail
node scripts/release.mjs notes "${GITHUB_REF_NAME}" > "${RUNNER_TEMP}/notes.md"
list=$(gh release list --repo "${GITHUB_REPOSITORY}" --limit 200 --json tagName,isDraft,isPrerelease) || { echo "::error::release list lookup failed"; exit 1; }
prev=$(printf '%s' "$list" | node -e 'const cur=process.argv[1].slice(1).split(".").map(Number);const cmp=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];const r=JSON.parse(require("fs").readFileSync(0,"utf8")).filter(x=>!x.isDraft&&!x.isPrerelease&&/^v\d+\.\d+\.\d+$/.test(x.tagName)).map(x=>[x.tagName,x.tagName.slice(1).split(".").map(Number)]).filter(x=>cmp(x[1],cur)<0).sort((a,b)=>cmp(a[1],b[1]));process.stdout.write(r.length?r[r.length-1][0]:"")' "${GITHUB_REF_NAME}")
start=(); [ -n "$prev" ] && start=(--notes-start-tag "$prev")
```

- **B1/B2:** then `gh release create "${GITHUB_REF_NAME}" --repo "${GITHUB_REPOSITORY}" --title "${GITHUB_REF_NAME}" --notes-file "${RUNNER_TEMP}/notes.md" --generate-notes "${start[@]}" --verify-tag`.
- **B3/B4:**
  1. Run `gh api "repos/${GITHUB_REPOSITORY}/releases/generate-notes" -f tag_name="${GITHUB_REF_NAME}"`, adding `-f previous_tag_name="$prev"` only if prev is non-empty, with `--jq .body > "${RUNNER_TEMP}/gen.md"`.
  2. If the call fails, the step fails and no release is created.
  3. `printf '\n\n' >> notes.md; cat gen.md >> notes.md`. If B1 order was observed reversed (B2), prepend instead.
  4. Then `gh release create … --notes-file … --verify-tag`, without --generate-notes.

"prev" means the last **published** stable release below this tag. Tags whose release failed are skipped, so the PR list is never shortened by them.

States:
- **Missing section:** verify fails, and publish never runs (needs at :40).
- **Release already exists (rerun):** create fails with "already exists". Intended.
- **Two tags at once:** each run uses the last published release, so both include all work since it.
- **No published release below the tag:** no start tag is passed.
- **Lookup failure:** the step fails (pipefail plus the explicit `||`).

Acceptance:
- **S3-1 (fork, numbered):**
  1. Put the candidate release.yml and S2 files on fork main at 9.0.1, with `## [9.0.1]` containing `- PROBE-HUMAN`.
  2. Publish v9.0.0 normally first.
  3. Tag and push v9.0.1.
  4. `gh release view v9.0.1 --json body -q .body` contains PROBE-HUMAN and `compare/v9.0.0...v9.0.1`, in the S0.a order.
- **S3-2 (fork):** a v9.0.2 tag with no section. Verify fails with the error above, and `gh release view v9.0.2` exits non-zero.
- **S3-3 (fork, skipped published release):**
  1. Tag v9.0.3 with no section, so it fails and no release exists.
  2. Then release v9.0.4 properly.
  3. The v9.0.4 body contains `compare/v9.0.1...v9.0.4` and lists the PRs merged after v9.0.1.
- **S3-4:** `git diff main -- .github/workflows/release.yml` changes only these:
  - the added timeout lines at the verify and publish jobs;
  - the added step after :37;
  - the replaced :47-54.
  - Lines :24-37 are unchanged.

---

## S4: version-bump helper (needs S2)

### scripts/lib/release-core.mjs (pure)

Command boundary:
- `Run = (cmd, args, opts?: {timeoutMs?}) => {code, stdout, stderr, timedOut, enoent}`.
- The real runner is `execFileSync` with `encoding: 'utf8'`, `env: {...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1'}` and a timeout.
- On a throw it maps status, stdout and stderr; `timedOut` is `err.code==='ETIMEDOUT'||err.signal==='SIGTERM'`; `enoent` is `err.code==='ENOENT'`.
- Timeouts: 60 000 ms for fetch, ls-remote, push and gh; 15 000 ms for everything else.

Functions:
- `redact(s)`: replaces `([a-z+]+://)[^/@\s]*@` with `$1[redacted]@`, and any `gh[pousr]_[A-Za-z0-9]{20,}` or `github_pat_[A-Za-z0-9_]{20,}` with `[redacted]`. Applied to every printed URL and child stderr.
- `parseRepo(url)`: accepts `https://[cred@]github.com/o/r(.git)?` and `git@github.com:o/r(.git)?`. Returns `{owner, repo}` or null.
- `remoteTagState(run, tag)`: runs `git ls-remote origin refs/tags/<tag> refs/tags/<tag>^{}`.
  - non-zero exit or timeout → throws `lookup failed`;
  - 0 lines → `{present:false}`;
  - otherwise `{present:true, commit}`, using the `^{}` sha if present.
- `remoteBranchSha(run, branch)`: runs `ls-remote --heads origin refs/heads/<branch>`. 0 lines → null; 1 → the sha; non-zero → throws.
- `reconcileTag({local, remote, target})`:

| local | remote | Result |
|---|---|---|
| null | null | create |
| target | null | push |
| target | target | done |
| null | target | done (prints `tag exists on origin`) |
| anything else | anything else | mismatch |

- `matchPrs(list, {owner, headRef, headSha?, state})`: keeps entries with `!isCrossRepository && headRepositoryOwner.login===owner && headRefName===headRef && state===state && (headSha===undefined || headRefOid===headSha)`. Returns `{kind: 'none'|'one'|'many', pr}`.
- `writeVersion(text, X, kind)`: `JSON.parse`, set `.version` (and for the lockfile also `.packages[""].version`), then `JSON.stringify(obj, null, 2) + '\n'` with the detected eol.
  - If `.packages[""]` is missing, it throws (the caller exits 1 before any mutation, because this runs in the precondition phase as a dry check).

Every gh call passes `--repo <owner>/<repo>` from the parsed origin. That overrides GH_REPO and the gh default repository.

### Lock

- Path: `$(git rev-parse --git-common-dir)/paseo-release.lock`, opened with `openSync(p, 'wx')`. Content: `{"pid":…,"started":ISO}`.
- **Acquired first**, before any state is read, for both prepare and tag.
- Removed in a `finally` and on SIGINT and SIGTERM.
- EEXIST → exit 5: `release: another release run holds <path> (pid <pid|unknown>, started <time|unknown>). If no run is active, delete that file and retry.`
- The lock covers all worktrees of one clone. Separate clones are protected by the remote checks and the non-forced push.

### `prepare <bump>`

Take the lock, then run these checks in order. Any failure exits 1 with nothing mutated:
1. `git remote get-url origin` → parseRepo; null → `release: cannot parse origin URL <redact(url)>`.
2. `git status --porcelain` is non-empty → `release: working tree is not clean`.
3. Current branch is not main → `release: run prepare on main (current: <b>)`.
4. `git fetch origin main` (no `--tags`) fails → `release: fetch failed: <redact(stderr)>`. If HEAD differs from origin/main → `release: main is not equal to origin/main; run git pull --ff-only`.
5. X = nextVersion. An error → `release: <message>`.
6. Tag check:
   - local `refs/tags/vX` exists, or remoteTagState is present → `release: tag vX already exists`;
   - a lookup error → `release: tag lookup failed: <redact>`.
7. Branch check:
   - local `refs/heads/release/vX` exists, or remoteBranchSha is non-null → `release: branch release/vX already exists`;
   - a lookup error → `release: branch lookup failed: <redact>`.
8. Changelog check:
   - lint(CHANGELOG) is non-empty → `release: CHANGELOG.md: <first problem>`;
   - unreleasedBody is '' → `release: add entries under ## [Unreleased] first`.
9. Dry-compute the new package.json, package-lock.json and CHANGELOG.md text in memory: writeVersion ×2 and rollUnreleased. An error → `release: <message>`.

Mutations, recording each done-step:
- **M1.** `git switch -c release/vX`.
- **M2.** Write the three computed files.
- **M3.** `git add package.json package-lock.json CHANGELOG.md`, then `git commit -m "Release X"`. Record `C = git rev-parse HEAD`.
- **M4.** `git push -u origin refs/heads/release/vX:refs/heads/release/vX`, with no force. A rejection means another clone made the branch: exit 2.
- **M5.** `gh pr create --repo o/r --base main --head release/vX --title "Release X" --body "<section body>\n\nAfter merge: npm run release:tag -- X"`.

If M5 exits non-zero, times out or hits ENOENT, reconcile with `gh pr list --repo o/r --head release/vX --base main --state open -L 100 --json number,url,state,headRefName,headRefOid,headRepositoryOwner,isCrossRepository` and `matchPrs(…, {headSha: C, state:'OPEN'})`:
- one → print the URL, exit 0;
- none → exit 3 `release: PR not created; open https://github.com/o/r/compare/main...release/vX`;
- many → exit 4;
- the list fails or ENOENT → exit 3 with the compare URL.

Closed or merged PRs never count as success.

On success, print the PR URL and `next: npm run release:tag -- X`.

Undo text on exit 2, printed with the done-steps:
- **Failed before M3 completed:** `git restore --source=HEAD --staged --worktree -- package.json package-lock.json CHANGELOG.md && git switch main && git branch -D release/vX`.
- **Failed after M3:** `git switch main && git branch -D release/vX`.
- **Remote branch.** Re-query with remoteBranchSha after the failure:
  - equals C → print `git push --force-with-lease=refs/heads/release/vX:C origin :refs/heads/release/vX`;
  - null → print nothing remote;
  - another sha → `origin release/vX is at <sha>, not this run's C; leave it`;
  - the query fails → `push state unknown; check git ls-remote origin refs/heads/release/vX. Delete only if it equals C, using --force-with-lease=refs/heads/release/vX:C`.
- An unconditional delete is never printed.

### `tag <X> [--commit <sha>]`

This never touches the working tree, and works from any branch, including a dirty tree.
1. X is not isVersion → exit 1. Parse origin as in prepare. Take the lock.
2. `git fetch origin main` (no `--tags`). A failure → exit 1 `release: fetch failed: <redact>`.
3. Find the target:
   - **With `--commit`:** `git rev-parse --verify <sha>^{commit}`. A failure → exit 1 `release: unknown commit <sha>`.
   - **Without:** `gh pr list --repo o/r --head release/vX --base main --state merged -L 100 --json number,mergeCommit,headRefName,headRepositoryOwner,isCrossRepository,state`, then matchPrs(state 'MERGED'):
     - none, or gh fails → exit 6 `release: no merged PR from release/vX in o/r; pass --commit <sha>`;
     - many → exit 4;
     - one → target = mergeCommit.oid.
4. `git merge-base --is-ancestor <target> origin/main` must exit 0. Exit 1 → `release: <target> is not on origin/main`; any other exit code → `release: ancestry check failed`.
5. `git show <target>:package.json`: its .version must equal X, else exit 1 `release: package.json at <target> is <v>, not X`.
6. `git show <target>:CHANGELOG.md`: lint gives [] and findSection(X) succeeds; otherwise exit 1 `release: <message>`.
7. Compare tags:
   - local = `git rev-parse -q --verify refs/tags/vX^{commit}`, or null;
   - remote = remoteTagState; a lookup failure → exit 1;
   - act on reconcileTag:
     - **create:** `git tag -a vX -m vX <target>`, then `git push origin refs/tags/vX:refs/tags/vX`;
     - **push:** push only;
     - **done:** `release: vX already on origin at <sha>`, exit 0;
     - **mismatch:** exit 7 `release: vX exists at <sha> (local|remote), expected <target>; not changing it`.
8. Print `https://github.com/o/r/actions/workflows/release.yml`.

If the push fails or times out, re-query remoteTagState:
- equals target → exit 0 (treat as done);
- absent or unknown → exit 2 `push state unknown or failed; rerun npm run release:tag -- X (it pushes the existing local tag), or delete it with git tag -d vX`;
- elsewhere → exit 7.

### package.json scripts (after :21)

`"release:prepare": "node scripts/release.mjs prepare"` and `"release:tag": "node scripts/release.mjs tag"`.

### Tests (fake `run` replaying a scripted table; the test asserts the exact ordered command log)

All draft rows are kept. Added or changed rows:

| Name | Scripted state | Expected |
|---|---|---|
| `lock before reads` | any | first command logged after lock acquisition; no git command before openSync |
| `two callers interleaved` | caller A completes prepare 0.3.0 (fake origin/main now has A's commit at HEAD on a branch); caller B then runs prepare 0.4.0 with HEAD on release/v0.3.0 | B exits 1 `run prepare on main` |
| `lock held` | lock pre-created | exit 5, zero commands run |
| `origin with credentials` | origin `https://x:ghp_FAKESECRET1234567890abcd@gitlab.com/o/r` | exit 1; stderr contains `[redacted]`, not `FAKESECRET` |
| `fetch stderr redacted` | fetch stderr contains `https://tok@github.com/o/r` | no `tok@` in output |
| `gh uses --repo` | any gh call | args include `--repo o/r` |
| `prepare gh fails, PR list` | create fails; list returns [], [1 match], [2 matches], [1 CLOSED], [1 cross-repo], [1 with other headRefOid] | 3 / 0 / 4 / 3 / 3 / 3 |
| `prepare push rejected` | push code 1 `non-fast-forward` | exit 2; remote undo not printed unless remoteBranchSha==C |
| `prepare push timeout, remote is other sha` | push timedOut; ls-remote returns other sha | exit 2, `leave it`, no delete line |
| `prepare fail before commit` | commit fails | undo text starts with `git restore --source=HEAD` |
| `prepare lockfile missing packages[""]` | lockfile without the root package | exit 1, no switch |
| `tag fetch has no --tags` | any | fetch args are exactly `fetch origin main` |
| `tag merged PR filters` | [cross-repo merged], [same-repo merged] | 6 / target used |
| `tag local A, remote B` | local A, remote B, target A | exit 7, no push |
| `tag push timeout, remote now target` | push timedOut; ls-remote returns target | exit 0 |
| `tag push timeout, unknown` | push timedOut; ls-remote fails | exit 2 |
| `writeVersion round-trip` | the real package.json and package-lock.json at X=0.2.0 | output byte-equal to input |

### Acceptance

- **S4-0:** run the test `writeVersion round-trip`. If it fails, the current files are not stable under JSON.stringify. In that case report it, and keep JSON rewriting only if the diff in S4-2 is still exactly the version lines. This was unverified at spec time.
- **S4-1:** `npm run check` exits 0, and all S4 tests pass.
- **S4-2 (fork, live, numbered):**
  1. Through a PR, add a real bullet under Unreleased and merge it.
  2. Run `git switch main && git pull --ff-only`.
  3. `npm run release:prepare -- patch` exits 0 and prints the PR URL. `gh pr diff` shows exactly 3 files: the package.json version line, the 2 package-lock.json version lines, and the CHANGELOG.md roll.
  4. Merge it.
  5. `npm run release:tag -- <X>` exits 0. `git ls-remote origin 'refs/tags/v<X>^{}'` equals the merge commit, and `git cat-file -t v<X>` prints `tag`.
  6. Rerun `release:tag -- <X>`: exit 0 with `already on origin`.
- **S4-3 (fork):**
  1. Create a local tag v9.9.9 at commit A and push a different v9.9.9 at B via `git push origin B:refs/tags/v9.9.9`.
  2. Make package.json 9.9.9 at a merged commit A on main.
  3. `release:tag -- 9.9.9 --commit A` exits 7, and `git ls-remote origin refs/tags/v9.9.9` is unchanged at B.

---

## S5: dev sync (needs the S0.b result)

Order: S5.1 merges to main → S5.0 → S5.2 (path A: dev-sync.yml merges; path B: manual catch-up, dev-sync.yml held back).

Repo merge methods (H4, checked by the human on 2026-11-28 with `gh repo view`): merge commit, squash and rebase are all allowed; the default is merge commit; merged branches are not deleted automatically. Because squash is allowed, a squash-merged change that was also pushed directly to dev leaves dev with commits that are not ancestors of main, so the manual divergence reset (S5.2 path A divergence message; S5-2) stays required. Optional mitigation, a repo-settings choice for the human and not part of any slice: turn off squash and rebase merging (`gh repo edit bearyjd/paseo-multi-profile --enable-squash-merge=false --enable-rebase-merge=false`, or Settings → General → Pull Requests).

### S5.1: shared publisher and guarded dev-release.yml

**scripts/dev-publish.sh** (new, bash, `set -euo pipefail`)
- Env: GH_TOKEN and GITHUB_REPOSITORY. Arg 1: TARGET, a full sha.
- Requires a full-history checkout.

1. Read the current tag: `out=$(git ls-remote origin refs/tags/dev-latest)`. A failure → `::error::dev-latest lookup failed`, exit 1.
2. If out is non-empty:
   - `cur=$(cut -f1 <<<"$out" | head -1)`.
   - If cur == TARGET, skip the tag move.
   - Otherwise `git fetch --no-tags origin "$cur"`. A failure → `::error::cannot fetch current dev-latest $cur; investigate`, exit 1.
   - Then run `git merge-base --is-ancestor "$cur" "$TARGET"` and capture its rc (0 = cur is behind, so continue):
     - otherwise run `git merge-base --is-ancestor "$TARGET" "$cur"` and capture rc2;
     - rc2 0 → `::notice::dev-latest is already at newer $cur; skipping`, exit 0;
     - any other combination, including rc 128 → `::error::dev-latest $cur and $TARGET are unrelated; not moving the tag. A human decides.`, exit 1.
3. Move the tag: `git tag -f dev-latest "$TARGET" && git push --force-with-lease=refs/tags/dev-latest:${cur:-} origin refs/tags/dev-latest`. With an empty cur, the lease means "must not exist".
4. Set the release fields:
   - `version=$(git show "$TARGET:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version')`;
   - title `Dev build ${TARGET::7} (after v${version})`;
   - notes as dev-release.yml:44, with `${TARGET}` in place of `${GITHUB_SHA}`.
5. `gh release view dev-latest --repo "$GITHUB_REPOSITORY"`:
   - succeeds → `gh release edit … --title --notes --prerelease`;
   - fails with "release not found" → `gh release create … --prerelease --verify-tag`;
   - any other failure → exit 1.

The script is idempotent. A rerun after a failure between steps 3 and 5 converges, because the tag is already at TARGET.

**dev-release.yml**
- Keep the group name `dev-release` at :11-13, so old and new runs share one group.
- publish job: `timeout-minutes: 10`; checkout :28 `with: fetch-depth: 0`.
- Replace :30-49 with one step, `env GH_TOKEN: ${{ github.token }}`, `run: bash scripts/dev-publish.sh "${GITHUB_SHA}"`.
- The push-to-dev trigger :7-9 is unchanged. Add a `workflow_dispatch:` trigger next to it, so S5.0 (N = 0) and S5.2 path B can publish by hand with `gh workflow run dev-release.yml --repo bearyjd/paseo-multi-profile --ref dev` (GITHUB_SHA is then the dev tip).

Rollout rule (README and PR text): do not rerun any Dev release or Dev sync run created before S5.1 merged. Those runs execute the old unguarded writer.

### S5.0: one-off fast-forward (human, after S5.1 is on main)

1. `git fetch origin`.
2. `git rev-list --left-right --count origin/main...origin/dev` prints `N\tM`.
   - M > 0: stop and see the divergence recovery below.
   - N > 0: `git push origin origin/main:refs/heads/dev`.
   - N = 0: dev already equals main, so no push event occurs. Run `gh workflow run dev-release.yml --repo bearyjd/paseo-multi-profile --ref dev` (the S5.1 dispatch trigger), then check S5.0-1.

Acceptance **S5.0-1**, within 15 minutes:
- `gh run list --repo bearyjd/paseo-multi-profile --commit <main sha>` shows a successful Dev release or Dev sync run.
- `gh release view dev-latest --json isPrerelease,name,body` gives isPrerelease true, a name containing `Dev build <short>`, and a body containing the full main sha.
- `git ls-remote origin refs/tags/dev-latest` equals the main sha.

### S5.2: dev sync after S5.0, by S0.b result

The S0.b result picks the path (H5). "Clean pass" is defined in S0.b.

#### Path A (clean S0.b pass): .github/workflows/dev-sync.yml

Triggers and settings:
- Triggers: `push: branches: [main]` and `workflow_dispatch`.
- Concurrency: group `dev-release`, `cancel-in-progress: false`.
- Top-level permissions: contents read.

Jobs:
- **sync:** ubuntu-latest, `timeout-minutes: 5`, contents write, checkout with fetch-depth 0, and output `target` from step `ff`.
- **check** (C1/C3 only): `uses: ./.github/workflows/ci.yml`. It checks GITHUB_SHA. Newer main tips have their own ci.yml run from the main push (ci.yml:4-5).
- **publish** (C1/C3):
  - `needs: [sync, check]`, `if: needs.sync.outputs.target != ''`;
  - `timeout-minutes: 10`, contents write, checkout fetch-depth 0;
  - `run: bash scripts/dev-publish.sh "${{ needs.sync.outputs.target }}"`.
- Under C2/C4, the bot's dev push triggers dev-release.yml, so dev-sync has no publish job.

The ff script, `set -euo pipefail`:
1. `git fetch origin main`, then `T=$(git rev-parse origin/main)`. T is the **remote main tip at run time**, not GITHUB_SHA, so whichever run survives in the group converges on the latest main.
2. `out=$(git ls-remote --heads origin refs/heads/dev)`. A failure → `::error::lookup failed`, exit 1.
3. Empty out:
   - C3/C4, and S0.b(i) did not report "allowed" → `::error::dev is missing and the bot token cannot create it. Run: git fetch origin && git push origin origin/main:refs/heads/dev`, exit 1.
   - Otherwise `git push origin "$T:refs/heads/dev"`, then `echo target=$T >> $GITHUB_OUTPUT`, exit 0.
4. `D=$(cut -f1 <<<"$out")`, then `git fetch origin dev`.
5. If D == T: `::notice::dev already at $T`, `target=$T`, exit 0.
6. Run `git merge-base --is-ancestor "$D" "$T"`:
   - rc 0, under C3/C4 with a non-empty `git diff --name-only "$D" "$T" -- .github/workflows` → `::error::This merge changes workflow files, which the bot token cannot push. Run: git fetch origin && git push origin origin/main:refs/heads/dev`, exit 1;
   - rc 0 otherwise → `git push --force-with-lease=refs/heads/dev:$D origin "$T:refs/heads/dev"`, `target=$T`;
   - rc 1 → the divergence message below, exit 1;
   - other rc → `::error::ancestry check failed`, exit 1.

Divergence message:

```
::error::dev ($D) has commits not on main ($T). A squash or rebase merge does not make them ancestors. A human: (1) runs git fetch origin and confirms their changes are on main ($T) (git log $T..$D; git diff $D $T), then (2) runs git push --force-with-lease=refs/heads/dev:$D origin $T:refs/heads/dev.
```

The force-with-lease in step (2) is the documented, ancestry-resetting recovery, and dev never gets direct pushes after this.

Added after the S5-2 run on 2026-12-01: a direct push to dev also runs dev-release.yml, which moves dev-latest to that commit. Resetting dev alone then leaves publishing refusing with `are unrelated`. So when dev-latest is not an ancestor of main, sync prints a second error:

```
::error::dev-latest ($L) is not on main either, so publishing would refuse to move it. After step (2), a human runs git push --force-with-lease=refs/tags/dev-latest:$L origin $T:refs/tags/dev-latest, then gh workflow run dev-sync.yml --ref main.
```

README.md:31 Dev bullet text:

> **Dev:** `dev` follows `main` automatically; each merge to main moves the `dev-latest` tag and refreshes one rolling prerelease. Install with `paseo plugin install github:bearyjd/paseo-multi-profile --ref dev-latest`. Do not push to dev directly; sync stops until a maintainer resets dev to main. If dev-latest looks stale, run `gh workflow run dev-sync.yml --ref main`.

Under C3/C4 add: "If a merge changes workflow files, run `git push origin origin/main:refs/heads/dev` by hand."

#### Path B (S0.b Inconclusive): manual catch-up, dev-sync.yml held back

An Inconclusive S0.b does not block S5.2; it switches S5.2 to this path. No dev-sync.yml is added. The S5.2 PR under path B contains only the README Dev text below.

The human fast-forwards dev to main by hand:

```
git fetch origin
M=$(git rev-parse origin/main)
git merge-base --is-ancestor origin/dev origin/main; echo "rc=$?"
```

- rc=0: dev is an ancestor of main. Push without force:

```
git push origin "$M:refs/heads/dev"
```

- rc=1: dev has commits not on main. Stop: (1) confirm those changes are on main (`git log origin/main..origin/dev; git diff origin/dev origin/main`), then (2) `git push --force-with-lease=refs/heads/dev:$(git rev-parse origin/dev) origin "$M:refs/heads/dev"`.
- Any other rc: stop and investigate; push nothing.

Then publish dev-latest. The push to dev triggers dev-release.yml. If `gh run list --repo bearyjd/paseo-multi-profile --workflow dev-release.yml --commit "$M"` shows no run within 15 minutes, or dev already equalled M (no push event), run:

```
gh workflow run dev-release.yml --repo bearyjd/paseo-multi-profile --ref dev
```

Acceptance **S5-B1**, within 15 minutes of the push or dispatch: `git ls-remote origin refs/heads/main refs/heads/dev refs/tags/dev-latest` shows one sha (M), and the dev-latest release name contains `Dev build <short M>` and its body contains M.

While path B is in force, dev does not follow main automatically; a maintainer repeats the commands above when dev needs to catch up. README.md:31 Dev bullet text under path B:

> **Dev:** `dev` is caught up to `main` by a maintainer, and each catch-up moves the `dev-latest` tag and refreshes one rolling prerelease. Install with `paseo plugin install github:bearyjd/paseo-multi-profile --ref dev-latest`. Do not push to dev directly.

Merge condition for dev-sync.yml: it is held back until a later S0.b re-run passes cleanly. That re-run picks the C row, and dev-sync.yml then merges as path A in its own PR, with the path A README text and acceptance.

### Acceptance (fork whose default branch has the candidate)

Under path B, S5-1, S5-2, S5-4, S5-5, S5-7 and S5-8 are deferred to the path A PR that merges dev-sync.yml. S5-3 and S5-6 exercise dev-publish.sh and run against dev-release.yml (rerun its failed jobs, or dispatch it) instead of dev-sync.yml.


- **S5-1:** a normal merge to main. Within 15 minutes, `git ls-remote origin refs/heads/dev refs/tags/dev-latest refs/heads/main` shows one sha three times. The dev-latest release name contains its short sha and the body contains the full sha.
- **S5-2:**
  1. Push D to dev only, then squash-merge D's change to main.
  2. sync fails with `has commits not on main`, and dev is still D.
  3. Run the printed recovery, including the dev-latest command when it is printed. The Dev release run started by step (2) is expected to fail with `are unrelated`. Then `gh workflow run dev-sync.yml --ref main`, and S5-1 holds.
- **S5-3:** make publish fail after the tag move once (for example, revoke `contents: write` on the release step on the fork), then rerun failed jobs. S5-1 holds.
- **S5-4 (cancelled newest event):**
  1. Merge A. While A's run is in progress, merge C, so C's run is pending.
  2. Then `gh run rerun <an older completed Dev sync run id for B>`, so B replaces C's pending run.
  3. After all runs finish, `git ls-remote origin refs/heads/main refs/heads/dev refs/tags/dev-latest` shows one sha (C). The dev-latest title and body contain C.
- **S5-5 (C1/C2, or S0.b(i) allowed):** delete dev, then merge to main. dev is recreated at the main tip and published. Under C3/C4 otherwise: sync fails with the `dev is missing` message.
- **S5-6:** the guard.
  1. Force-push dev-latest to an unrelated orphan commit on the fork.
  2. Rerun publish: it fails with `are unrelated`, and the tag is unchanged.
- **S5-7 (C3/C4):** a PR changing .github/workflows. Sync fails with the manual-push message, and dev is unchanged.
- **S5-8:** `grep -c 'dev-publish.sh' .github/workflows/dev-release.yml .github/workflows/dev-sync.yml` gives 1 for dev-release.yml and 1 for dev-sync.yml under C1/C3, or 0 for dev-sync.yml under C2/C4.

---

## S6: manifest media (S0.c result required)

Files:
- `git mv docs/screenshots/{sidebar-tree,workspace-menu,profiles-screen}.png assets/screenshots/`. README.md:18 paths change to `assets/screenshots/…`.
- paseo-plugin.json:6 is always the three `assets/screenshots/<f>.png` relative paths, in README order. `media: []` is never shipped (H2).
- paseo-plugin.json `requirements.paseo` (:8), by S0.c result:
  - **M1 / M1s:** unchanged, `>=0.17.4`;
  - **M2 / M3:** raised to `>=<V_min>`, the first version that accepts the manifest (S0.c step 6);
  - **M4 / Inconclusive:** treated the same as M2/M3, with the minimum raised to `>=0.18.1`, the version whose manifest code was actually read (§0). If S0.c step 5 shows that 0.18.1 also REJECTs the relative variant, the candidate manifest itself is wrong: stop, fix the candidate, and rerun S0.c before S6 merges.
  - When the minimum is raised, the S6 PR also adds a CHANGELOG `## [Unreleased]` bullet saying so, because it is user-visible (older Paseo versions can no longer install the plugin).
- The **registry listing** needs absolute URLs (protocol plugin-registry.js:45). It is not changed by this slice; S6.1 builds it from the S6 merge commit (`npm run release:registry -- <S6 merge sha>`).

**scripts/lib/manifest-check.mjs** (pure)

Signature: `checkManifest(manifest, pkgFiles, fsInfo /* (p)=>{exists, isFile, isSymlink, realInside} */) -> string[]`.

Checks:
- `id` is a non-empty string → else `id is required`.
- `requirements.paseo` is a non-empty string → else `requirements.paseo is required`.
- `icon` is **required**:
  - absent → `icon is required`;
  - isAssetPath (copied from 0.18.1 manifest.js:11-19, citing it);
  - `/\.png$/i` → else `icon must be a .png`;
  - plus the file checks below.
- `media` is **required** and must be an array:
  - absent or not an array → `media must be an array`.
  - Per index i:
    - not a string → `media[i] must be a string`;
    - `http:` → `media[i] must use https`;
    - `https:` but `new URL` fails → `media[i] is not a valid URL`;
    - otherwise isAssetPath, else `media[i] is not a relative path inside the package`.
- File checks for the icon and relative media:
  - not exists → `<field> not found: <p>`;
  - isSymlink at any path component → `<field> must not be a symlink`;
  - not realInside → `<field> resolves outside the package`;
  - not a file → `<field> is not a file`;
  - not under `files` → `<field> is not shipped (not under package.json files)`.
  - "Under files" means an entry f either ends with `/` with `p.startsWith(f)`, or equals p. Globs never match.

**scripts/check-manifest.mjs**
- fsInfo uses `lstatSync` on each path component, plus `realpathSync` compared against `realpathSync(cwd) + sep`.
- Prints `::error::<msg>` per error and exits 1 if there are any, else 0.
- A JSON parse failure exits 1 with the message.

ci.yml:40-41 is replaced by a step `Manifest check`: `node scripts/check-manifest.mjs`.

Tests (tests/manifest-check.test.mjs). Each case gives exactly one error with the text above:
- `../x.png`, `/abs.png`, `a\\b.png`, `http://x/y.png`, a missing file, `docs/x.png`, `5`, `media:"x"`, the media key removed, the icon removed, `assets/icon.svg`, and a symlink (fsInfo isSymlink true).
- The M1 manifest with an all-good fsInfo gives [].

Acceptance:
- **S6-1:** `npm run check` exits 0, and CI "Manifest check" passes.
- **S6-2:**
  - `git grep -n docs/screenshots -- README.md` prints nothing;
  - `ls assets/screenshots` lists 3 files;
  - `ls docs/screenshots` fails.
- **S6-3:**
  1. `ln -s /etc/hostname assets/screenshots/evil.png`, then add it to media locally.
  2. `node scripts/check-manifest.mjs` exits 1 with the symlink error.
  3. Revert.
- **S6-4 (live, git install on 0.18.1):**
  1. `paseo plugin install github:bearyjd/paseo-multi-profile --ref <branch> --id mp-s6`.
  2. `paseo plugin ls --json` shows mp-s6 with media equal to the manifest array, and name and icon present.
  3. Remove mp-s6.
  - This verifies manifest media only, **not** the registry gallery.
- **S6-5 (after merge):** `curl -sSI <each pinned raw URL>` returns 200 with `content-type: image/png` (the pinned URLs are the ones S6.1 builds).
- **S6-6:** `node -p "require('./paseo-plugin.json').requirements.paseo"` prints the value the S0.c branch above selects, and that branch is named in the PR.
- **Listing:** the gallery deliverable is S6.1. It is not marked done by S6-4.

Flag for the human: docs/features/agent-defaults/specs.md:24 points screenshots at docs/screenshots; after S6 that should be assets/screenshots/.

---

## S6.1: registry listing (needs S6 merged, and S4)

The Paseo registry listing has its own `media` (registry.d.ts:35), parsed with PublishedPluginDetailSchema (registry.js:59-63), and its entries must be absolute URLs (protocol plugin-registry.js:45; `new URL` at :54-55). The release helper prepares the listing update (H1).

### Step 1: investigate first (unverified at spec time)

Before writing the submit code, the builder finds out how plugin listings get into the Paseo registry: a submission API, a PR to a registry repo, or a form. Record the finding, with its source, in the S6.1 PR description. The slice then takes exactly one of these branches:
- **Automatable path found** (an API, or a PR to a registry repo that `gh` can open): `release:registry` prints the listing by default, and submits it only with `--submit`. A PR-based submission uses `gh … --repo <registry owner>/<registry repo>`, named explicitly in the code (not origin). The PR description records the submission target and how a submission is confirmed.
- **No automatable path** (a form, or unknown): `release:registry` only prints the listing JSON, with one stderr line `release: submit this listing by hand: <where, from step 1>`. `--submit` is not implemented and is rejected as a usage error (exit 1).

### The command: `npm run release:registry -- <sha>`

A new `registry` subcommand in scripts/release.mjs. The usage text from S2 gains `| registry <sha> [--submit]`. package.json gets `"release:registry": "node scripts/release.mjs registry"` after the S4 scripts.

1. `<sha>` must be a full 40-hex commit sha, else exit 1 `release: registry needs a full commit sha`. Parse origin with parseRepo (as in S4 prepare step 1).
2. `git fetch origin main` (no `--tags`), then `git merge-base --is-ancestor <sha> origin/main` must exit 0. Exit 1 → `release: <sha> is not on origin/main`; any other exit code → `release: ancestry check failed`. A raw URL pinned to a sha that is not on main could disappear.
3. `git show <sha>:paseo-plugin.json` (the file at that commit, not the working tree). A parse failure → exit 1 `release: paseo-plugin.json at <sha>: <message>`.
4. Build the listing media with `listingMedia` (below). Its errors exit 1, for example `release: paseo-plugin.json at <sha> has no media` for a commit from before S6.
5. Check every URL with `checkMediaResponse` (below). Any failure → exit 8 `release: <url> returned <status> <content-type>` (or `<error>`), one line per failing URL. Nothing is printed to stdout and nothing is submitted.
6. Print the listing JSON to stdout: `{"id": <manifest id>, "media": [<urls>]}`, `JSON.stringify(…, null, 2)`. Other listing fields (for example the optional `icon` URL, plugin-registry.js:43) are added only if step 1 shows the listing needs them.
7. Only with `--submit` on the automatable branch: submit, then confirm (as recorded in step 1). Confirmed → exit 0. A non-zero exit, timeout or ENOENT, with the submission not confirmed by a re-query → exit 9 `release: listing submission not confirmed; submit the printed listing by hand`, with the listing JSON still printed. Under a PR-based submission, if the re-query finds the PR, print its URL and exit 0 (as in S4 prepare's M5 reconcile).

Same rules as S4:
- Every gh call passes `--repo` explicitly (from the parsed origin, or the named registry repo for a registry PR).
- The `Run` boundary, `GIT_TERMINAL_PROMPT=0`/`GH_PROMPT_DISABLED=1` env and timeouts are those of S4; the HTTP check has a 30 000 ms timeout per URL.
- Every printed URL, error message and child stderr goes through `redact()`.
- It takes no lock, like `notes`: it changes no repo state. (A submitting run changes only registry state.)

### scripts/lib/registry-listing.mjs (pure)

- `listingMedia(manifest, {owner, repo, sha}) -> string[]`, throws `ListingError` on failure:
  - `media` not an array, or empty → `paseo-plugin.json at <sha> has no media`;
  - an entry that is not a string matching `^assets/screenshots/[^/]+\.png$` → `media[i] is not an assets/screenshots/*.png path`;
  - otherwise each entry `p` maps to `https://raw.githubusercontent.com/<owner>/<repo>/<sha>/<p>`, in manifest order. For this repo that is `https://raw.githubusercontent.com/bearyjd/paseo-multi-profile/<sha>/assets/screenshots/<f>.png`.
- `checkMediaResponse(url, {status, contentType, error}) -> string | null`: null only for status 200 with a content-type whose media type is `image/png`; otherwise the exit 8 message. The real fetch (Node 22 `fetch`, `redirect: 'error'`, an AbortSignal timeout) lives in release.mjs behind an injectable `http(url)`.

### Tests (tests/registry-listing.test.mjs, plus rows in tests/release.test.mjs)

| Name | Input | Expected |
|---|---|---|
| `listingMedia happy` | the S6 manifest, `bearyjd/paseo-multi-profile`, a 40-hex sha | the three raw URLs, in order, exactly in the format above |
| `listingMedia empty` | `media: []` | ListingError `has no media` |
| `listingMedia missing` | media key removed | ListingError `has no media` |
| `listingMedia bad entry` | `docs/x.png`, `../x.png`, `https://e/x.png`, `5` | ListingError `media[0] is not …` each |
| `checkMediaResponse ok` | 200, `image/png` | null |
| `checkMediaResponse ok with params` | 200, `image/png; charset=binary` | null |
| `checkMediaResponse fails` | 404; 200 `text/html`; `error: 'timeout'` | a message each |
| `registry not on main` | ancestry rc 1 | exit 1, no http call |
| `registry short sha` | `abc1234` | exit 1, zero commands run |
| `registry url fails` | one fake http 404 | exit 8, stdout empty |
| `registry prints listing` | all fake http 200 png | exit 0, stdout parses to `{id, media}` |
| `registry gh uses --repo` | `--submit`, PR branch | every gh call has `--repo` |
| `registry redacts` | origin with a fake-secret credential | no secret in output |
| `registry submit not confirmed` | `--submit`, submit fails, re-query empty | exit 9, listing on stdout |

### Ordering

- Run it after S6 merges, with the S6 merge commit sha.
- Run it again after any release whose merged changes touch `assets/screenshots/` or the manifest `media`, with that release's merge commit sha R.

### Acceptance

- **S6.1-0:** the S6.1 PR description records the step 1 finding and its source, and names the branch taken.
- **S6.1-1:** `npm run check` exits 0, and all S6.1 tests pass.
- **S6.1-2 (live, read-only):** `npm run release:registry -- <S6 merge sha>` exits 0 and prints a listing whose media are the three pinned URLs. `curl -sSI` on each returns 200 with `content-type: image/png` (this is S6-5).
- **S6.1-3:** `npm run release:registry -- <a sha from before S6>` exits 1 with `has no media`.
- **S6.1-4 (automatable branch only):** one real `--submit` exits 0, and the registry entry (`<registry>/plugins/<id>.json`, registry.js:70) shows the pinned media URLs. On the print-only branch, the human submits the printed listing by hand and records where.

---

## S7: docs (after S3, S4, S5 and S6.1)

README.md:28-30 is replaced by the following (the :31 Dev text is as in S5, path A or path B, and :32 is kept). The step 5 wording follows the S6.1 branch taken:

```
### Stable releases

1. Every user-visible change adds a bullet under `## [Unreleased]` in CHANGELOG.md, in the same PR. CI-only and docs-only PRs are exempt. Never add a second Unreleased heading (CI rejects it).
2. On an up-to-date, clean `main` (`git pull --ff-only`): `npm run release:prepare -- <patch|minor|major|X.Y.Z>`. It bumps package.json and package-lock.json, moves the Unreleased notes under the new version, and opens a `release/vX` PR.
3. Review and merge that PR.
4. `npm run release:tag -- X.Y.Z` tags the merge commit (annotated) and pushes it. The Release workflow checks the version, that the tag is on main, and the changelog section, then publishes the changelog section plus GitHub's PR list since the last published release.
5. If the release changed the screenshots or the manifest `media`: `npm run release:registry -- <release merge sha>`. It builds the registry listing's media as raw.githubusercontent.com URLs pinned to that commit, checks each returns HTTP 200, and prints the listing JSON. <Automatable branch: add `--submit` to submit it. Print-only branch: submit the printed listing at <where>.>

Exit codes: 0 done, 1 precondition failed (nothing changed), 2 failed part-way (undo steps printed), 3 open the PR by hand, 4 several matching PRs, 5 another run holds the lock, 6 no merged release PR (pass --commit), 7 the tag exists elsewhere (not changed), 8 a listing media URL is not reachable (nothing printed or submitted), 9 listing submission not confirmed (submit the printed listing by hand).

Manual fallback: edit the version in package.json and both version fields in package-lock.json, edit CHANGELOG.md, merge, then `git tag -a vX -m vX <merge sha> && git push origin vX`.

If a release fails because the changelog section was missing, do not move or re-push the tag. Add the section and release the next patch version. A published release is never deleted to fix notes; edit its notes instead.
```

playbooks/roles/builder/instructions.md: add a bullet after :11: `- For user-visible changes, add a bullet under the existing "## [Unreleased]" heading in CHANGELOG.md. Never add a second Unreleased heading.`

Acceptance:
- **S7-1:** `grep -c '^## \[Unreleased\]' CHANGELOG.md` prints 1.
- **S7-2:** `grep -o 'release:[a-z]*' README.md | sort -u` prints exactly release:prepare, release:registry and release:tag.
- **S7-3:** the README step 5 names the S6.1 branch actually taken (no `<…>` placeholder left).

---

## Live end-to-end (after all slices)

E2E-1: cut the next real patch.
1. Its Unreleased bullets are the real user-visible changes since 0.2.0 (this feature's own bullets). No `test` entries.
2. Follow S4-2 steps 2–6 on the real repo. Record R = the release merge sha.

Expected:
- (a) The release vX exists; its body has the changelog bullets plus `compare/v0.2.0...vX`.
- (b) Within 15 minutes, record M = `git ls-remote origin refs/heads/main`. dev and dev-latest equal M, and R is an ancestor of M (`git merge-base --is-ancestor R M`).
- (c) `paseo plugin install github:bearyjd/paseo-multi-profile --ref vX --id mp-e2e` lists media per the S6 branch. Remove mp-e2e afterwards.
- Under S5.2 path B, check (b) after the manual catch-up (S5-B1), not within 15 minutes of the merge.
- The registry gallery is not part of E2E-1; that is S6.1 (run it for E2E-1 only if the release changed screenshots).

## Resolved questions

The human answered H1–H6; the answers are applied in the slices named.

- **H1 (registry listing media):** the release helper prepares the registry listing update. The registry requires absolute https URLs (protocol plugin-registry.js:45), so the listing uses raw.githubusercontent.com URLs pinned to a main commit sha. Applied in S6.1 (`npm run release:registry -- <sha>`); how listings reach the registry is investigated first in S6.1 step 1.
- **H2:** if the S0.c probe shows Paseo 0.17.4 rejects the manifest (M2 or M3), raise `requirements.paseo` to the first version that accepts it and ship the screenshots. Shipping `media: []` is no longer an option. M4 and Inconclusive are treated the same, with the minimum raised to 0.18.1. Applied in S0.c and S6.
- **H3:** adding a CHANGELOG bullet in each PR stays guidance only. CI checks structure and the current-version section only. This matches the specs as written (S2 ci.yml step, S7 README step 1); no change.
- **H4:** checked by the human on 2026-11-28 with `gh repo view`: merge commit, squash and rebase are all allowed; the default is merge commit; merged branches are not deleted automatically. Because squash is allowed, the S5 manual reset for any direct push to dev stays required. Optional mitigation: turn off squash and rebase in the repo settings. Recorded in S5.
- **H5:** an Inconclusive S0.b does not block S5.2. It switches S5.2 to path B, a manual one-off catch-up of dev to main, and dev-sync.yml does not merge until a later S0.b re-run passes cleanly. Applied in S0 and S5.2.
- **H6** (2026-12-01, after the probes): in S0.b, a missing detector run counts as ok-silent when the control passed. As first written, rows C1 and C3 could never be selected, because the absence they describe was ruled Inconclusive. Under this rule the 2026-11-30 run ([probes.md](probes.md)) is a clean pass: **C1**, (i) allowed, (ii) allowed. **S5.2 takes path A**, with a publish job in dev-sync.yml. Applied in S0.

## Not checked or run

This list records the state at spec time. R1, R2, R7, S0.b(i)/(ii) and the 0.17.4 schema have since been probed: see [probes.md](probes.md).

- npm run check (no node_modules).
- Any Actions run.
- R1, R2, R7 and S0.b(i)/(ii).
- The 0.17.4 schema.
- The registry and gallery with real data; the registry submission path. S6.1 depends on it: S6.1 step 1 investigates it and picks the automatable or print-only branch.
- Renovate's lockfile behaviour.
- Whether vitest collects .mjs files.
- The JSON.stringify round-trip of package.json and package-lock.json (S4-0; that check was interrupted).
- GitHub concurrency semantics.
- Which @getpaseo/server versions exist between 0.17.4 and 0.18.1 (S0.c step 6).
- That raw.githubusercontent.com serves the PNGs with `content-type: image/png` (S6-5, S6.1).
- The planner's web-ui citations.
- This feature's plan text (not on disk).

---

## Spec dispositions

Needs-human items first. H1–H5 have since been answered (see "Resolved questions" and the human-answer entries at the end); the "needs-human" labels below record the state at spec time.

**#7: needs-human (H1, now resolved by S6.1); the factual objection is accepted**
- Verified:
  - protocol/dist/plugin-registry.js:45 is `media: z.array(z.string().url())`;
  - :54-55 run `new URL`;
  - registry.js:59-63 parses the document;
  - index.js:188-194 copies local manifest media.
- So a git install and the registry listing are different data, and relative paths cannot go in the registry.
- Change: S6-4 now verifies manifest media only. The M1b "future tag" URLs are replaced by URLs pinned to the S6 merge commit, checked with curl in S6-5. The listing was left pending H1 (now S6.1), and E2E-1 no longer claims the gallery.

**#6: accepted; needs-human for H4 (now resolved: squash allowed, reset stays required)**
- Verified: dev-release.yml:34-35 force-pushes unconditionally. A squash merge does not make D an ancestor.
- Change: dev-publish.sh fails closed on unrelated refs and on ancestry rc 128. Its tag push uses force-with-lease. The divergence message prints an explicit human reset with force-with-lease. S5-2 exercises the squash case and its recovery, and S5-6 the unrelated-ref case.
- The repo's merge-method settings were not read (that check was interrupted), so they were H4; the human has since checked them.

**#9: accepted; needs-human for H5 (now resolved: Inconclusive selects S5.2 path B)**
- S0.a is now a self-contained fixture (a literal notes file plus two scratch tags), so it needs no S2 or S3 files.
- Added rules:
  - runs are queried by SHA;
  - absence after 15 minutes is Inconclusive;
  - push 2 is built on the destination SHA accepted from push 1;
  - unlisted combinations, including the two cited, are Inconclusive.
- Whether Inconclusive must block S5.2 was H5 (answered: it does not; it selects path B). The planner's table is not on disk, so its exact rows were not reopened.

**#1: accepted**
- Verified: the draft printed an unconditional `git push origin --delete` and switched branch without restoring files.
- Change: undo for the remote branch is printed only when ls-remote equals this run's commit C, using `--force-with-lease=refs/heads/release/vX:C`. An unknown state prints "inspect only", and another SHA prints "leave it". A failure before the commit prints `git restore --source=HEAD …` first.
- Tests: `prepare push timeout, remote is other sha` and `prepare fail before commit`.

**#2: accepted**
- Verified: the draft checked preconditions 1–8 before taking the lock.
- Change: the lock is taken first and every check runs under it. Tests: `lock before reads` (ordered command log) and `two callers interleaved`.

**#3: accepted**
- Verified: the draft printed the raw origin URL and child stderr. Paseo redacts these at managed-source.js:398-406 and :435-440.
- Change: `redact()` (URL credentials plus gh token patterns) is applied to all printed URLs and stderr. Tests use a fake-secret origin and fake-secret stderr.

**#4: accepted**
- Verified: gh 2.46.0 has `-R/--repo` and a default `-L` of 30. The JSON fields headRepositoryOwner, isCrossRepository and headRefOid exist; PR #14 shows them.
- Change:
  - every gh call passes `--repo` from the parsed origin;
  - `-L 100`;
  - matchPrs filters by owner, not cross-repo, headRefName, state and (for prepare) headRefOid == C;
  - prepare reconciles only OPEN PRs, so a CLOSED one does not count as success (exit 3);
  - tag uses only MERGED PRs.

**#5: accepted**
- Verified: concurrency is workflow-level, a newer pending run is replaced, and dev-release.yml:44 puts the SHA in the body.
- Change:
  - sync targets the remote main tip read at run time, not GITHUB_SHA, so any surviving run converges;
  - publish uses that target;
  - S5-4 is rewritten around a cancelled newest event (a rerun of B replacing pending C) and asserts main == dev == dev-latest, with the title and body containing C;
  - the sleep-based test is removed.

**#8: accepted**
- Verified: 0.18.1 manifest.js:27 (`requirements.strict()`) and :35-36 (parse plus validatePluginRequirements).
- Change:
  - S0.c runs 0.17.4's own `readPluginManifest` on the exact candidate manifest and assets, for each variant;
  - new rows M1, M1s (media stripped but accepted), M2, M3 and M4, with precedence Inconclusive > reject > accept;
  - the contradictory OR criterion is removed.

**#10: accepted**
- Verified: dev-release.yml:7-9 triggers only on a push to dev, so N=0 produces no event.
- Change:
  - dev-sync.yml gets a `workflow_dispatch` repair path, and S5.0 documents the N=0 path;
  - S0.b probes creating a missing ref and updating an existing one as separate items;
  - a missing dev under C3/C4 (unless creation is allowed) fails with the manual-push message;
  - S5-5 is conditional on the probe result.

**#11: accepted**
- The `tag` and `prepare` fetch is now `git fetch origin main` without `--tags`. Remote tags are read only with ls-remote, and local tags with rev-parse.
- Tests: `tag fetch has no --tags` and `tag local A, remote B` → exit 7.
- S4-3 now uses a conflicting local tag A and remote tag B.

**#12: accepted**
- S4-2 adds `git pull --ff-only` after the setup merge.
- `npm version` is replaced by writeVersion, which writes package.json and both lockfile fields itself, so the old S4-4 "either outcome" check is gone and one successful end-to-end prepare is required.
- Tag-push timeout recovery re-queries the remote object: target → 0, absent or unknown → 2 with a rerun instruction, elsewhere → 7.
- Added S4-0, the round-trip test (unverified).

**#13: accepted**
- Verified: gh 2.46.0 `release create --notes-start-tag`; the publish gate is at release.yml:40.
- Change:
  - prev = the highest published, non-draft, non-prerelease stable release below the tag, from `gh release list`;
  - `set -euo pipefail` plus an explicit lookup-failure exit;
  - an empty prev means no start tag;
  - S3-3 tests that a failed-and-unpublished tag is skipped.

**#14: accepted**
- Change:
  - the order is now S5.1 → S5.0 → S5.2, so dev receives the guarded workflow before sync exists;
  - both workflows keep the existing group name `dev-release` (dev-release.yml:11-13), so no group migration is needed;
  - the publish steps are one mandatory script, dev-publish.sh, which is idempotent, so a failure between the tag move and the release write converges on rerun (S5-3);
  - README and the PR forbid rerunning workflow runs created before S5.1.

**#15: accepted**
- Verified: paseo-plugin.json:5-6 and package.json:16.
- Change: `media` and `icon` are now required. Symlinks are rejected via per-component lstat plus realpath containment. Tests cover a removed media key, a removed icon and a symlink. S6-3 is a live symlink check.

**#16: accepted**
- Added `lint()` (exactly one Unreleased heading, duplicate sections, duplicate link definitions, heading format), run in CI and in prepare and tag.
- The footer is now only the trailing run of link definitions, so an inline link definition keeps the bullets after it. A multi-bullet fixture test covers this.

**#17: accepted**
- E2E-1 uses real entries.
- It records the release merge sha R and the main tip M separately, and checks dev == M and that R is an ancestor of M.
- A forward-recovery section covers published releases, dev and dev-latest, the fast-forward and the registry.

**#18: accepted**
- Verified: the v0.2.0 body lists PR #12, the playbooks.
- Change:
  - the skeleton adds the playbooks bullet, and a coverage rule is added;
  - S3-4 now allows the timeout lines at the verify job (:18) and the publish job (:41), and keeps :24-37 unchanged;
  - S5-4 and S5-1 check the full SHA in the release body.

Rejected: none.

### Human answers to H1–H5 (applied after spec time)

**Human decision 1: H1–H5 recorded; applied**
- `## Needs-human questions` is renamed `## Resolved questions` and records the five answers, each pointing at the slice it changes.
- H3 needed no spec change. H4's checked settings are recorded in S5.

**Human decision 2: S6 ships the screenshots on every S0.c branch; applied**
- The heading no longer says the registry listing is pending H1.
- The "M2 / M3 / M4 / Inconclusive: keep `[]`" branch is deleted. paseo-plugin.json media is always the three `assets/screenshots/*.png` paths.
- M2/M3 raise `requirements.paseo` to V_min, found by the new S0.c step 6. M4 and Inconclusive raise it to 0.18.1. Added S6-6.
- S0.c row M4 no longer says "ship `[]`", step 3 no longer probes a `[]` variant, and the S0 rule "Inconclusive blocks the dependent slice" names the S0.c exception.
- "They are handed to the H1 owner" is replaced by a pointer to S6.1.
- Added: if 0.18.1 also rejects the relative variant, S6 stops and the candidate is fixed (raising the minimum cannot help then).

**Human decision 3: new slice S6.1, registry listing; applied**
- S6.1 is placed after S6, with the investigate-first step 1 and both branches (automatable: print by default, `--submit` to submit; none: print only).
- `npm run release:registry -- <sha>` builds pinned raw.githubusercontent.com URLs, checks each for HTTP 200 (and `image/png`, matching S6-5), and prints or submits the listing.
- New exit codes 8 (URL check failed) and 9 (submission not confirmed) are added to §1. Codes 0–7 keep their meanings.
- Same `--repo` binding, `Run` boundary and `redact()` rules as S4. Pure `listingMedia` and `checkMediaResponse` have unit tests.
- Ordering: after S6 merges, and again after any release that changes screenshots. Depends on S6 merged and S4.
- The slice order line and the forward-recovery entry for the registry listing are updated.

**Human decision 4: S5.2 split into paths A and B; applied**
- Path A (clean S0.b pass) is the dev-sync.yml spec as written. "Clean pass" is defined in S0.b, and S0.b now "selects" rather than "gates" S5.2.
- Path B (Inconclusive): exact commands for the manual fast-forward (`git merge-base --is-ancestor origin/dev origin/main`, then `git push origin <main sha>:refs/heads/dev`, then `gh workflow run dev-release.yml` if needed), acceptance S5-B1, a path B README Dev text, and the merge condition for dev-sync.yml (a clean S0.b re-run).
- dev-release.yml had no `workflow_dispatch` trigger (§0: push-to-dev only), so S5.1 now adds one. S5.0's N = 0 repair uses it instead of waiting for dev-sync.yml.
- The S5 acceptance list says which checks are deferred under path B.

**Human decision 5: "Not checked or run" updated; applied**
- "The repo's merge-method settings" is removed (checked by the human, H4).
- "The registry submission path" is kept, noting that S6.1 depends on it. Two new unverified items from decisions 2 and 3 are added (versions between 0.17.4 and 0.18.1; the raw URL content-type).

**Human decision 6: dependencies and S7; applied**
- S7 now waits for S6.1, documents `release:registry` as README Releases step 5, and lists exit codes 8 and 9. S7-2 expects release:registry too; S7-3 is new.
- S7's Dev text follows S5 path A or B. E2E-1 points the gallery at S6.1 and checks dev == main after the manual catch-up under path B.

**Human decision 7: these entries; applied**
- One entry per decision above. The earlier entries #6, #7 and #9 keep their text, with notes that H1, H4 and H5 are now resolved.

### H6 (applied after the probes)

**Human decision 8: S0.b counts a missing run as ok-silent after a passing control; applied**
- S0 general rule and S0.b amended. S0.a and S0.c rules are unchanged.
- The earlier disposition "absence after 15 minutes is Inconclusive" (#9) now holds everywhere except that one S0.b case.
- S5.2 takes path A. Path B stays in the spec as the fallback for a later re-run that is not a clean pass.

### Review fixes (2026-12-03)

An adversarial review of v0.2.0..v0.2.1 (see the handoff in PR #34) led to these changes. Where this section and the text above differ, this section wins.

- `prepare` and `tag` push with `--no-follow-tags`, so `push.followTags` cannot publish other tags. `prepare` creates the release branch with an empty lease, so a branch that appears meanwhile is never taken over.
- `prepare` and `tag` also check every URL of `git remote get-url --push --all origin`: each must name the same repository as origin's fetch URL (https, scp-style ssh or `ssh://`, compared without regard to case), or they exit 1 before changing anything. The refused URL is not printed, only its owner and repository, because a URL can carry credentials of any shape.
- Every main ancestry check in release.mjs, release.yml and dev-sync.yml uses `refs/remotes/origin/main`. release.mjs and dev-sync.yml fetch it explicitly (`git fetch origin +refs/heads/main:refs/remotes/origin/main`); release.yml relies on its full-history checkout, which fetches every branch, so a local branch or tag named `origin/main` cannot stand in for it and a single-branch clone cannot leave it stale. (Scripts outside release.mjs, such as the playbook scripts, are separate.)
- dev-sync.yml: the CI job runs on the commit that will be published (the `ref` input of ci.yml), after sync, so CI for an older commit cannot authorize a newer one. A first step refuses any ref but `main`. dev-release.yml refuses any ref but `dev` in a `guard` job. The recovery commands name the inspected commit and start with `git fetch origin`.
- `registry` requires the argument to be a commit, not a tag object. Raw media URLs encode each path part. Owner names are compared without regard to case.
- changelog.mjs ignores headings and link definitions inside code fences (also when rolling a release, so the real footer is the one rewritten), reports an unclosed fence, and treats a version with a component above 2^53 as invalid, including as the result of a bump. A backtick fence cannot have a backtick in its info string, and only spaces or tabs may follow a closing fence.
- A manual run of Dev release or Dev sync on the wrong branch gets a concurrency group of its own, so it cannot displace a queued sync. The publish job checks out the commit it publishes, so that commit's own `dev-publish.sh` runs.

Parsing of repository URLs is strict: the host must be github.com, user info cannot contain `?` or `#`, and a trailing slash, the default https port, a mixed-case host and `ssh://` with a port are accepted. The origin URL is never printed in an error, only a description of why it was refused.

Known limits, accepted: the changelog scanner recognises fences indented up to three spaces, not one opened on a list-marker line (`- ~~~js`), which can lead to wrong compare links that lint does not catch. GitHub compares expressions without regard to case, so a manual run on a branch named `Main` or `Dev` joins the shared concurrency group before its (case-sensitive) guard refuses it, and can displace a queued run; the next merge to main repairs that. Also:  a branch cut before these changes still carries the old workflow files, and a manual run on it uses them. The CI steps that run on a newer target commit are those of the workflow file at the commit that started the run. Both are properties of how GitHub picks workflow files; only a repository ruleset would change them.
