# paseo-multi-profile

A [Paseo](https://paseo.sh) plugin that separates workspaces into profiles (for example **home** and **work**) on a single daemon. Providers and models are shared; workspaces are not.

- **Sidebar view** "Workspaces by profile": group by profile, filter projects by one profile or show all. The choice is per device.
- **New workspace field**: pick the profile at creation; it defaults to the one your device is viewing.
- **Move workspaces** between profiles from the sidebar view.
- **Optional env separation**: per-profile environment variables (e.g. a separate API key) injected into agents opened in that profile's workspaces.

Profiles are a label (`profile:<id>`) on each workspace. This is organisation, not access control.

## Screenshots

Sample data only.

| Sidebar tree | Workspace menu | Profiles screen |
| --- | --- | --- |
| ![Sidebar tree grouped by profile](assets/screenshots/sidebar-tree.png) | ![Right click menu on a workspace](assets/screenshots/workspace-menu.png) | ![Profiles screen with assignment list](assets/screenshots/profiles-screen.png) |

## Install

```bash
paseo plugin install github:bearyjd/paseo-multi-profile
```

Then enable the view in **Settings > Sidebar > Sidebar view**.

## Releases

### Stable releases

1. Every user-visible change adds a bullet under `## [Unreleased]` in `CHANGELOG.md`, in the same PR. CI-only and docs-only PRs are exempt. Never add a second Unreleased heading (CI rejects it).
2. On an up-to-date, clean `main` (`git pull --ff-only`): `npm run release:prepare -- <patch|minor|major|X.Y.Z>`. It bumps `package.json` and `package-lock.json`, moves the Unreleased notes under the new version, and opens a `release/vX` PR.
3. Review and merge that PR.
4. `npm run release:tag -- X.Y.Z` tags the merge commit (annotated) and pushes it. The Release workflow checks the version, that the tag is on `main`, and the changelog section, then publishes the changelog section plus GitHub's PR list since the last published release.
5. `npm run release:registry -- <release merge sha>` prepares the update for the Paseo plugin registry. The registry (`getpaseo/plugins`) pins one commit per plugin and keeps installing it until someone updates the pin, so a release does not reach registry installs on its own. The command prints the record fields to set (the commit pins, and the screenshots as raw.githubusercontent.com URLs pinned to that commit, each checked for HTTP 200). It submits nothing: open a pull request on `getpaseo/plugins` changing `plugins/bearyjd/paseo-multi-profile.json`, or a new submission issue (see its README).

Exit codes of these commands: 0 done, 1 precondition failed (nothing changed), 2 failed part-way (undo steps printed), 3 open the PR by hand, 4 several matching PRs, 5 another run holds the lock, 6 no merged release PR (pass `--commit`), 7 the tag exists elsewhere (not changed), 8 a listing media URL is not reachable (nothing printed).

Manual fallback: edit the version in `package.json` and both version fields in `package-lock.json`, edit `CHANGELOG.md`, merge, then `git tag -a vX.Y.Z -m vX.Y.Z <merge sha> && git push origin vX.Y.Z`.

If a release fails because the changelog section was missing, do not move or re-push the tag. Add the section and release the next patch version. A published release is never deleted to fix notes; edit its notes instead.

### Dev and pinning

- **Dev:** `dev` follows `main` automatically; each merge to main moves the `dev-latest` tag and refreshes one rolling prerelease. Install with `paseo plugin install github:bearyjd/paseo-multi-profile --ref dev-latest`. Do not push to dev directly; sync stops until a maintainer resets dev to main. If dev-latest looks stale, run `gh workflow run dev-sync.yml --ref main`. The tag only moves forward. Do not rerun a Dev release run created before `scripts/dev-publish.sh` was added: it would move the tag without that check.
- Pin a stable version with `--ref v0.2.0`. Without `--ref`, the install follows the default branch.

## Develop

```bash
npm install
npm run check                    # typecheck and tests
paseo plugin install "$(pwd)"   # once
paseo plugin reload paseo-multi-profile
```

Layout: `shared/` (settings schemas), `server/` (hooks), `client/` + `index.client.tsx` (UI).
