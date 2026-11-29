# Release polish: design choices

I read README.md, OVERVIEW.md, package.json, paseo-plugin.json, renovate.json, .gitignore, the three workflows and git refs. The repo has no agent guide (CLAUDE.md or AGENTS.md).

## Facts this design rests on (with evidence)
- Stable release: the trigger is the tag `v[0-9]+.[0-9]+.[0-9]+` (.github/workflows/release.yml:8). The tag must equal `v${package.json version}` (release.yml:24-30) and the tagged commit must be on origin/main (release.yml:32-37). Then `gh release create --generate-notes --verify-tag` runs (release.yml:51-54). The notes come from GitHub's auto-generator, so they list merged PRs.
- Dev release: every push to `dev` force-moves the `dev-latest` tag and creates or edits one prerelease (dev-release.yml:8-9, 30-49). Its title reads the package.json version (dev-release.yml:41-43).
- CI runs on push to main and dev, on PRs, and via workflow_call (ci.yml:4-7). It checks the manifest only for `id` and `requirements.paseo` (ci.yml:40-41).
- The README documents the manual release flow: bump, merge, `git tag v0.2.0 && git push origin v0.2.0` (README.md:33-37).
- package.json `version` is "0.2.0" (package.json:4). package-lock.json still says `"version": "0.0.0"` at lines 3 and 9. The 0.2.0 release commit f7a6c65 changed only package.json (`git show f7a6c65 --stat`).
- Tags: v0.2.0 is annotated (`git cat-file -p v0.2.0` shows a tagger). v0.1.0 and v0.1.1 are lightweight (`git for-each-ref`, objecttype commit).
- dev: `git rev-list --left-right --count origin/main...origin/dev` gives `9 0`. dev is strictly behind main, so it can fast-forward. dev's tip is 0283a62. `git ls-tree origin/dev .github` lists only ci.yml, so dev does not yet contain dev-release.yml. A push to dev runs the workflow file from dev's own tree, so dev-latest will not publish until dev picks up main.
- Manifest: `"media": []` (paseo-plugin.json:6) and `"icon": "assets/icon.png"` (paseo-plugin.json:5). The `files` allowlist in package.json:5-17 includes `assets/` but not `docs/`.
- Screenshots: docs/screenshots/profiles-screen.png is 2160x2000, sidebar-tree.png is 640x1280 and workspace-menu.png is 640x1440 (`file`). README.md:15-19 already shows them and calls them sample data.
- History is not conventional-commit (`git log`, e.g. "Release 0.2.0", "Add plugin icon"). Every change lands via a merged PR (#1 to #14).
- SDK: the @getpaseo/plugin 0.17.4 types contain no `media` symbol (grep over its .d.ts and .js finds only an unrelated ACP file). The installed CLI is 0.18.1, and its server has a manifest schema at node_modules/@getpaseo/server/dist/server/server/plugins/manifest.js. My read of it was not approved, so the `media` item shape (string path or object, allowed directories, size limits) is **unverified**.

## Assumptions (only one sensible answer)
- A1. Stay on GitHub Releases. No npm, and `private: true` stays (package.json:3).
- A2. package.json `version` remains the single source of truth. The tag check in release.yml:24-30 and the main-ancestry check stay unchanged.
- A3. No conventional-commit or semantic-release tooling. Version numbers are chosen by a human.
- A4. No changes to client/, server/, shared/ or index.* files. ci.yml keeps its mobile-safety and manifest steps.
- A5. The helper keeps package-lock.json's root version in sync with package.json. `npm version` does this already, and it fixes today's 0.0.0 drift as a side effect.
- A6. The dev prerelease notes stay as the fixed text in dev-release.yml:44. A changelog does not describe rolling builds.

## Choice 1: Release notes source
Question: where do stable release notes come from?
- (a) Keep `--generate-notes` only. Configure .github/release.yml (the GitHub categories file) to group PRs by label. Zero upkeep. Quality depends on PR titles and labels. Nothing exists in the repo for offline readers.
- (b) A hand-written CHANGELOG.md in Keep a Changelog format with an `## [Unreleased]` section. The helper renames Unreleased to the new version. release.yml extracts that section with awk/sed and passes it via `--notes-file`. Gives the best prose and works offline, but needs discipline and can be forgotten.
- (c) A hybrid of (b) and auto notes: `--notes-file` with the changelog section, plus `--generate-notes`. gh appends the generated notes after the given notes (behaviour R2 below).
- (d) Auto notes only at release time, then commit them back into CHANGELOG.md. This needs a write-back commit to main from CI, which clashes with PR-only flow and branch protection.
Recommendation: **(c)**. Every change already goes through a PR, so the generated list is reliable. A short human summary on top serves plugin users. The publish step fails if the section for the tagged version is missing or empty, which catches a forgotten changelog. Backfill 0.1.0, 0.1.1 and 0.2.0 from the existing GitHub releases.
Why: it keeps auto notes as a safety net and adds no tooling.
Hard to reverse: no. Changelog format is somewhat sticky once users link to anchors.
Who else reaches this path: GitHub Release readers and `gh release view`; Paseo CLI users who install with `--ref vX`, since CHANGELOG.md is not in `files` (package.json:5-17) and so not packaged. That is fine, but decide whether to add it (Q3). Other playbook agents (builder or doc-writer roles under playbooks/roles/) would need to know to add Unreleased entries, so add that to their instructions or the PR template.

## Choice 2: Version-bump helper form
Question: how does one step do bump plus tag while keeping the existing gate that the tag must be on main?
It is impossible to tag on main before the bump PR merges, so "one step" really means one command per phase, or a CI job that tags after merge.
- (a) An npm script with plain `npm version <x> --no-git-tag-version`, plus git and gh. For example `npm run release:prepare -- minor` creates release/vX, bumps package.json and the lockfile, rolls the changelog, commits and opens a PR. After merge, `npm run release:tag` checks out and pulls main, reads the version, then creates and pushes an annotated `vX` tag. That is two commands. Local, transparent, no new CI permissions.
- (b) A workflow_dispatch "Prepare release" workflow taking a bump input. It opens the PR with GITHUB_TOKEN. Caveat: PRs and tags created with GITHUB_TOKEN do not trigger other workflows (behaviour R1), so CI would not run on that PR and a tag push would not fire release.yml without a PAT or GitHub App. That adds a secret.
- (c) Auto-tag on merge: a workflow on push to main notices that the package.json version changed with no matching tag, and tags it. True one step (merge = release). It has the same GITHUB_TOKEN trigger problem, unless it calls the publish logic inline or via workflow_call. Release then becomes implicit on any version change, so an accidental bump releases.
- (d) Plain `npm version` with its default git tag. It tags the commit on the release branch, not on main. Release.yml then fails the ancestry check for merge commits; it passes only if the branch is fast-forwarded. Rejected.
Recommendation: **(a)**, written as a small Node script (scripts/release.mjs) rather than bash, so it runs anywhere Node 22 runs (ci.yml:20). It refuses to run with a dirty tree, with a branch other than main for the tag phase, if the tag already exists locally or on the remote, or if the CHANGELOG Unreleased section is empty. It creates annotated tags, matching v0.2.0.
Why: no new secrets. Every gate in release.yml stays the enforcement point. Matches the documented flow in README.md:35.
Hard to reverse: no.
Who else reaches this path: humans and agents run the same npm script. Paseo agents through the CLI or MCP need `gh` auth for the PR phase; if it is missing, the script should print the PR URL to open by hand rather than fail half-way. Contributors who still tag by hand keep working because release.yml is unchanged. A file under scripts/ is not in `files`, so it is not shipped to plugin installs.

## Choice 3: Lockfile version drift
Question: should CI enforce that package-lock.json's root version equals package.json?
- (a) The helper fixes it, with no enforcement.
- (b) Add a check in ci.yml next to the manifest sanity step (ci.yml:40-41).
Recommendation: **(b)**. It is a one-line node check, and it stops a hand bump from drifting again. Do the 0.0.0 to 0.2.0 fix in the first PR.
Hard to reverse: no. Who else: every PR, Renovate PRs (renovate.json) and release.yml/dev-release.yml through workflow_call. Renovate lockfile updates keep the root version, so it should not break them, but that is unverified (R5).

## Choice 4: dev branch sync policy
Question: how does dev stay in step with main?
- (a) A documented manual rule: after each merge to main, `git push origin main:dev` (a fast-forward), done by a human or by the release:tag phase of the helper. Simple, but it gets forgotten (today's lag shows this).
- (b) A CI auto-sync job on push to main that fast-forwards dev (`git push origin HEAD:dev`, no force). It fails loudly if dev has diverged. Caveat: a push made with GITHUB_TOKEN does not trigger dev-release.yml (R1), so dev-latest would not refresh. The job would need to call the dev publish inline or via workflow_call, or use a PAT or App token.
- (c) Treat dev as the integration branch: features merge to dev, and dev is merged into main for releases. This reverses the current practice (all PRs target main) and changes what dev-latest means.
- (d) Retire dev and point dev-release at main. Simplest, but it removes the place for pre-main previews.
Recommendation: **(b) with fast-forward only**, invoking the dev publish logic through a reusable workflow. This means refactoring dev-release.yml to add `workflow_call` with a sha input. If dev has diverged the job fails and a human merges. Also do a one-off fast-forward now (9 commits, 0 ahead), which brings dev-release.yml onto dev.
Why: the current history shows dev is only ever a trailing copy of main. Automating that removes the lag without needing new secrets.
Hard to reverse: medium. Choosing (c) later would change contributor habits and what dev-latest means to installers.
Who else reaches this path: users who installed with `--ref dev-latest` (README.md:36) get a refresh on every main merge. Any agent or human that pushes directly to dev: under ff-only, their commits block sync until merged to main, which is the intended signal. Branch protection on dev, if any, may reject the bot push (R4).

## Choice 5: Listing media
Question: which images go into `media` and from where?
- (a) Reference docs/screenshots/*.png directly and add `docs/screenshots/` to `files`. One copy, but it ships docs into installs.
- (b) Copy or move them to assets/screenshots/. `assets/` is already in `files` (package.json:16). README links get updated or kept.
- (c) Use absolute raw.githubusercontent URLs pinned to a tag. Nothing extra is shipped, but it ties the listing to GitHub and breaks on renames.
Recommendation: **(b) by move with README path updates**, if the schema takes package-relative paths like `icon` does (paseo-plugin.json:5). Order the items as the README does: sidebar tree, workspace menu, Profiles screen (README.md:17-19). The images are mixed sizes and aspect ratios (640x1280, 640x1440, 2160x2000), so check whether the listing crops; it may need a consistent ratio (R3). Add a CI check that every media path exists. This blocks on the unverified schema.
Hard to reverse: no. Who else: the Paseo plugin listing, desktop/mobile/web clients rendering it, and older daemons (`requirements.paseo >=0.17.4`). If the 0.17.x schema is strict, an unknown or mistyped media shape could reject the manifest for those daemons (R3).

## Choice 6: Where the polish is documented
- (a) Update the README Releases section (README.md:33-37).
- (b) Add a RELEASING.md.
Recommendation: **(a)**. The section is short, and maintainers read it there. Not hard to reverse.

## Runtime behaviours types cannot settle (and the live check)
- R1. Events created with GITHUB_TOKEN (a push to dev, a tag push, PR creation) do not trigger other workflows. Check: in a fork or a test branch, push from a job with GITHUB_TOKEN and see whether dev-release.yml or ci.yml runs.
- R2. With gh, `--notes-file` plus `--generate-notes` puts the given notes before the generated ones. Check: `gh release create vtest --draft --notes-file x --generate-notes` on a scratch tag, then delete it.
- R3. The `media` item shape, path base, allowed types and sizes, and whether 0.17.4 accepts the field. Check: read node_modules/@getpaseo/server/dist/server/server/plugins/manifest.js (CLI 0.18.1) and the 0.17.4 equivalent, then `paseo plugin install "$(pwd)"` and reload with media filled, on both versions, and view the listing.
- R4. Branch protection or rulesets on dev and main (whether a bot can push to dev; whether tag pushes are restricted). Check: `gh api repos/bearyjd/paseo-multi-profile/rulesets` and the branch protection settings.
- R5. Whether Renovate lockfile updates keep the root `version`. Check: inspect the next Renovate PR diff.
- R6. Whether origin/dev as fetched here is current. Check: `git fetch origin dev` and repeat the rev-list count.

## What I did not check
I did not read the server manifest schema (command not approved), run `npm run check`, query GitHub for branch protection or release contents, or look at the GitHub Releases UI.

## Open questions only the human can answer
- Q1. Are you willing to add a PAT or GitHub App secret? If yes, options 2(b)/(c) and a simpler 4(b) become possible.
- Q2. What is dev for: a trailing mirror of main (recommended reading), or a real integration branch ahead of main?
- Q3. Should CHANGELOG.md ship inside the plugin (add it to `files`), or stay on GitHub only?
- Q4. Move the screenshots to assets/ (changing README paths), or keep them in docs/ and ship docs/screenshots/?
- Q5. Is release-by-merge (auto-tag when the version changes on main) acceptable, or must tagging stay a deliberate human act?
- Q6. Should the screenshots be recaptured at a consistent aspect ratio for the listing, given they are still sample data?
