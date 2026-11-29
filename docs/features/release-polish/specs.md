# Release polish: final build specs (reconciled)

Source: the reconciled plan (choices 1c, 2a, 3b, 4b, 5b, 6a; Q1–Q6 at their defaults) plus the critique dispositions. Each slice is one PR to main. Nothing in S0 merges.

Slice order: S0 → S1 → S2 → S3 → S4 → S5.1 → S5.0 → S5.2 → S6 → S7.

## Rollback and forward recovery

Reverting a slice PR undoes only code. Published state needs forward recovery:
- **A bad stable release vX:** never move the tag. Edit the notes with `gh release edit vX --notes-file <f>`, or release vX+1 patch. Delete a release only if nobody can have installed it yet, and record that in the PR.
- **dev / dev-latest:** fix forward. Run `gh workflow run dev-sync.yml --repo bearyjd/paseo-multi-profile --ref main` after the fix merges.
- **The S5.0 fast-forward:** this cannot be undone safely. dev only ever moves forward to main.
- **The registry listing:** owned by H1. Nothing in this spec publishes to the registry.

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

Error format:
- Every error is one stderr line: `release: <reason>`.
- Every string printed from a URL or from child stderr goes through `redact()` (§S4) first.

---

## S0: probes (human-run, gated, nothing merges)

General rules:
- Record every probe by exact ref and SHA.
- Query runs by SHA: `gh run list --repo <fork> --commit <sha> --json databaseId,event,conclusion,headSha`.
- Wait at most 15 minutes. A run that is absent after 15 minutes is **Inconclusive**, never a negative row.
- Any observed combination that is not a row of a table is Inconclusive.
- Precedence when rows overlap: Inconclusive > fail rows > success rows.
- Inconclusive blocks the dependent slice.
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

**S0.b (R1/R7, bot-token push semantics; gates S5.2)**
The planner's tables C1–C4 apply, with these additions:
- The probe-dst workflow uses `actions/checkout@v4` with the default token and pushes tag `probe-r1-fired-<full sha>`.
- Push 2 must be built on the destination SHA accepted from push 1. Record both SHAs.
- "Push succeeded and the detector run is absent after 15 minutes" is Inconclusive.
- "Detector completed with failure before its tag step" is Inconclusive.
- "Success, then a transport error twice" is Inconclusive.
- Only fully observed rows select C1 or C3.
- Probe separately:
  - (i) bot creating a missing `dev` ref at a commit whose workflows differ from main's default;
  - (ii) bot fast-forwarding an existing dev across a workflow-file change.
  - Record each as allowed, rejected or Inconclusive.

**S0.c (0.17.4 whole-manifest acceptance; gates S6)**
1. `mkdir /tmp/p0174-pkg && cd /tmp/p0174-pkg && npm init -y && npm install --ignore-scripts @getpaseo/server@0.17.4`.
2. In a separate dir `/tmp/p0174-run`, write `check.mjs`. It imports `/tmp/p0174-pkg/node_modules/@getpaseo/server/dist/server/server/plugins/manifest.js` by absolute path and calls `readPluginManifest(process.argv[2])`. It prints `ACCEPT <JSON of media>` or `REJECT <message>`.
3. For each candidate dir (M1 relative paths, M1b https URLs, M4 `[]`), copy the exact candidate paseo-plugin.json plus assets/ into it and run `node /tmp/p0174-run/check.mjs <dir>`.
4. If readPluginManifest does not exist in 0.17.4, the result is Inconclusive.
5. Repeat on 0.18.1 using the installed path from §0.

Outcome rows:
- **M1:** both versions ACCEPT the relative variant with media preserved.
- **M1s:** 0.17.4 ACCEPTs but media is stripped (unknown key). This is allowed: the manifest stays valid and 0.17.4 shows no media.
- **M2:** 0.17.4 REJECTs with a message mentioning media.
- **M3:** REJECT for another reason (for example requirements).
- **M4:** no variant is acceptable; ship `[]`.
- Inconclusive otherwise.

Acceptance S0-1: each probe has exactly one row recorded, with the observed values (SHAs, the run IDs, output lines). Each Inconclusive is named, together with the slice it blocks.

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

Order: S5.1 merges to main → S5.0 → S5.2.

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
- The trigger is unchanged.

Rollout rule (README and PR text): do not rerun any Dev release or Dev sync run created before S5.1 merged. Those runs execute the old unguarded writer.

### S5.0: one-off fast-forward (human, after S5.1 is on main)

1. `git fetch origin`.
2. `git rev-list --left-right --count origin/main...origin/dev` prints `N\tM`.
   - M > 0: stop and see the divergence recovery below.
   - N > 0: `git push origin origin/main:refs/heads/dev`.
   - N = 0: dev already equals main, so no push event occurs. Run the repair `gh workflow run dev-sync.yml --repo bearyjd/paseo-multi-profile --ref main` after S5.2 merges. Until then, S5.0-1 is checked after S5.2.

Acceptance **S5.0-1**, within 15 minutes:
- `gh run list --repo bearyjd/paseo-multi-profile --commit <main sha>` shows a successful Dev release or Dev sync run.
- `gh release view dev-latest --json isPrerelease,name,body` gives isPrerelease true, a name containing `Dev build <short>`, and a body containing the full main sha.
- `git ls-remote origin refs/tags/dev-latest` equals the main sha.

### S5.2: .github/workflows/dev-sync.yml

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
::error::dev ($D) has commits not on main. A squash or rebase merge does not make them ancestors. A human: (1) confirms their changes are on main (git log origin/main..$D; git diff $D origin/main), then (2) runs git push --force-with-lease=refs/heads/dev:$D origin origin/main:refs/heads/dev.
```

The force-with-lease in step (2) is the documented, ancestry-resetting recovery, and dev never gets direct pushes after this.

README.md:31 Dev bullet text:

> **Dev:** `dev` follows `main` automatically; each merge to main moves the `dev-latest` tag and refreshes one rolling prerelease. Install with `paseo plugin install github:bearyjd/paseo-multi-profile --ref dev-latest`. Do not push to dev directly; sync stops until a maintainer resets dev to main. If dev-latest looks stale, run `gh workflow run dev-sync.yml --ref main`.

Under C3/C4 add: "If a merge changes workflow files, run `git push origin origin/main:refs/heads/dev` by hand."

### Acceptance (fork whose default branch has the candidate)

- **S5-1:** a normal merge to main. Within 15 minutes, `git ls-remote origin refs/heads/dev refs/tags/dev-latest refs/heads/main` shows one sha three times. The dev-latest release name contains its short sha and the body contains the full sha.
- **S5-2:**
  1. Push D to dev only, then squash-merge D's change to main.
  2. sync fails with `has commits not on main`, and dev is still D.
  3. Run the printed recovery. Then `gh workflow run dev-sync.yml --ref main`, and S5-1 holds.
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

## S6: manifest media (S0.c result required; the registry listing is pending H1)

Files:
- `git mv docs/screenshots/{sidebar-tree,workspace-menu,profiles-screen}.png assets/screenshots/`. README.md:18 paths change to `assets/screenshots/…`.
- paseo-plugin.json:6, by S0.c result:
  - **M1 / M1s:** the three `assets/screenshots/<f>.png` relative paths;
  - **M2 / M3 / M4 / Inconclusive:** keep `[]`; that is H2.
- The **registry listing** needs absolute URLs (protocol plugin-registry.js:45). It is not changed by this repo. After S6 merges, the URLs are `https://raw.githubusercontent.com/bearyjd/paseo-multi-profile/<S6 merge commit sha>/assets/screenshots/<f>.png`, pinned to a commit sha, which is immutable and exists once S6 merges. They are handed to the H1 owner.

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
- **S6-5 (after merge):** `curl -sSI <each pinned raw URL>` returns 200 with `content-type: image/png`.
- **Listing:** the gallery deliverable stays **pending H1**. It is not marked done by S6-4.

Flag for the human: docs/features/agent-defaults/specs.md:24 points screenshots at docs/screenshots; after S6 that should be assets/screenshots/.

---

## S7: docs (after S3, S4 and S5)

README.md:28-30 is replaced by the following (the :31 Dev text is as in S5, and :32 is kept):

```
### Stable releases

1. Every user-visible change adds a bullet under `## [Unreleased]` in CHANGELOG.md, in the same PR. CI-only and docs-only PRs are exempt. Never add a second Unreleased heading (CI rejects it).
2. On an up-to-date, clean `main` (`git pull --ff-only`): `npm run release:prepare -- <patch|minor|major|X.Y.Z>`. It bumps package.json and package-lock.json, moves the Unreleased notes under the new version, and opens a `release/vX` PR.
3. Review and merge that PR.
4. `npm run release:tag -- X.Y.Z` tags the merge commit (annotated) and pushes it. The Release workflow checks the version, that the tag is on main, and the changelog section, then publishes the changelog section plus GitHub's PR list since the last published release.

Exit codes: 0 done, 1 precondition failed (nothing changed), 2 failed part-way (undo steps printed), 3 open the PR by hand, 4 several matching PRs, 5 another run holds the lock, 6 no merged release PR (pass --commit), 7 the tag exists elsewhere (not changed).

Manual fallback: edit the version in package.json and both version fields in package-lock.json, edit CHANGELOG.md, merge, then `git tag -a vX -m vX <merge sha> && git push origin vX`.

If a release fails because the changelog section was missing, do not move or re-push the tag. Add the section and release the next patch version. A published release is never deleted to fix notes; edit its notes instead.
```

playbooks/roles/builder/instructions.md: add a bullet after :11: `- For user-visible changes, add a bullet under the existing "## [Unreleased]" heading in CHANGELOG.md. Never add a second Unreleased heading.`

Acceptance:
- **S7-1:** `grep -c '^## \[Unreleased\]' CHANGELOG.md` prints 1.
- **S7-2:** `grep -o 'release:[a-z]*' README.md | sort -u` prints exactly release:prepare and release:tag.

---

## Live end-to-end (after all slices)

E2E-1: cut the next real patch.
1. Its Unreleased bullets are the real user-visible changes since 0.2.0 (this feature's own bullets). No `test` entries.
2. Follow S4-2 steps 2–6 on the real repo. Record R = the release merge sha.

Expected:
- (a) The release vX exists; its body has the changelog bullets plus `compare/v0.2.0...vX`.
- (b) Within 15 minutes, record M = `git ls-remote origin refs/heads/main`. dev and dev-latest equal M, and R is an ancestor of M (`git merge-base --is-ancestor R M`).
- (c) `paseo plugin install github:bearyjd/paseo-multi-profile --ref vX --id mp-e2e` lists media per the S6 branch. Remove mp-e2e afterwards.
- The registry gallery is not part of E2E-1; that is H1.

## Needs-human questions

- **H1 (registry listing media):** the registry listing has its own `media` (registry.d.ts:35), and it must be absolute URLs (protocol plugin-registry.js:45). Who submits or updates the listing, does the submission expand manifest paths, and should it use the S6 commit-pinned raw URLs? Until answered, the plugin-listing deliverable is pending.
- **H2:** if S0.c gives M2 or M3, either raise `requirements.paseo` to the first version that accepts the manifest, or ship `[]` and defer.
- **H3:** confirm the per-PR Unreleased-bullet rule stays advisory. CI enforces only structure and the current-version section.
- **H4:** the repo's allowed merge methods (`gh api repos/bearyjd/paseo-multi-profile --jq '{allow_squash_merge,allow_merge_commit,allow_rebase_merge}'`, not run). If squash is allowed, accept that any direct dev push needs the S5 human reset.
- **H5:** S0.b rows for combinations that the planner's table does not list are recorded as Inconclusive. Confirm that Inconclusive blocks S5.2, rather than the human picking C2/C4 manually.

## Not checked or run

- npm run check (no node_modules).
- Any Actions run.
- R1, R2, R7 and S0.b(i)/(ii).
- The 0.17.4 schema.
- The registry and gallery with real data; the registry submission path.
- Renovate's lockfile behaviour.
- Whether vitest collects .mjs files.
- The JSON.stringify round-trip of package.json and package-lock.json (S4-0; that check was interrupted).
- GitHub concurrency semantics.
- The repo's merge-method settings.
- The planner's web-ui citations.
- This feature's plan text (not on disk).

---

## Spec dispositions

Needs-human items first.

**#7: needs-human (H1); the factual objection is accepted**
- Verified:
  - protocol/dist/plugin-registry.js:45 is `media: z.array(z.string().url())`;
  - :54-55 run `new URL`;
  - registry.js:59-63 parses the document;
  - index.js:188-194 copies local manifest media.
- So a git install and the registry listing are different data, and relative paths cannot go in the registry.
- Change: S6-4 now verifies manifest media only. The M1b "future tag" URLs are replaced by URLs pinned to the S6 merge commit, checked with curl in S6-5. The listing stays pending H1, and E2E-1 no longer claims the gallery.

**#6: accepted; needs-human for H4**
- Verified: dev-release.yml:34-35 force-pushes unconditionally. A squash merge does not make D an ancestor.
- Change: dev-publish.sh fails closed on unrelated refs and on ancestry rc 128. Its tag push uses force-with-lease. The divergence message prints an explicit human reset with force-with-lease. S5-2 exercises the squash case and its recovery, and S5-6 the unrelated-ref case.
- The repo's merge-method settings were not read (that check was interrupted), so they are H4.

**#9: accepted; needs-human for H5**
- S0.a is now a self-contained fixture (a literal notes file plus two scratch tags), so it needs no S2 or S3 files.
- Added rules:
  - runs are queried by SHA;
  - absence after 15 minutes is Inconclusive;
  - push 2 is built on the destination SHA accepted from push 1;
  - unlisted combinations, including the two cited, are Inconclusive.
- Whether Inconclusive must block S5.2 is H5. The planner's table is not on disk, so its exact rows were not reopened.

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
