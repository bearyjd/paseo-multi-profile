# paseo-multi-profile

A [Paseo](https://paseo.sh) plugin that separates workspaces into profiles (for example **home** and **work**) on a single daemon. If you use Paseo with many projects, it adds a sidebar view that groups your workspaces by profile and lets you filter to one. Providers and models are shared by all profiles; workspaces are not. Profiles are a label (`profile:<id>`) on each workspace. This is organisation, not access control: anyone who can reach the daemon can open any workspace, and the "All" view shows everything.

## Features

- **Sidebar view** "Workspaces by profile": a collapsible tree of profile, project, workspace. Filter to one profile or show all. The choice is per device.
- **Recent and Pinned views**: chips next to All and each profile. Recent has a limit of 1 to 100 (default 5).
- **Pin or unpin** a workspace from its row or the workspace header.
- **New workspace field**: pick the profile at creation; it defaults to the one your device is viewing, and there is a "No profile" option.
- **Move workspaces** between profiles, or archive them, from the sidebar view (right click or long press).
- **Profiles screen**: add, rename, remove and reorder profiles, and assign workspaces from a list (works on phones). Select mode assigns many workspaces to one profile at once, checks each change against the host, and keeps failures selected for a retry. Home and Work exist by default.
- **Back up and move profiles**: on the Profiles screen, Export copies your profiles as text and Import checks pasted text, then applies it as Merge or Replace in one save, or not at all. Environment values are left out of an export unless you switch them on (the text then holds them in plain text). Import asks first when it would overwrite or delete environment values. Workspace labels and device settings are not changed.
- **Optional env separation**: per-profile environment variables (e.g. a separate API key) injected into agents opened in that profile's workspaces, optionally limited to listed providers. Changes apply the next time an agent session opens.
- **Privacy**: the plugin sends nothing to any other service and downloads nothing.

Environment values are stored unencrypted in the daemon's plugin settings on the host, clients connected to the daemon can read them on the Profiles screen, and programs the agent runs can read them. This is not a secret vault.

## Install

Requires Paseo 0.17.4 or later.

```bash
paseo plugin install github:bearyjd/paseo-multi-profile
```

Then enable the view in **Settings > Sidebar > Sidebar view**. A **Profiles** item appears in the sidebar header.

To pin a stable version, add `--ref` with a release tag (see [Dev and pinning](#dev-and-pinning)). Without `--ref`, the install follows the default branch.

## How profiles, Recent and Pinned work

- **Profiles**: each workspace carries at most one profile label. Open the Profiles screen to manage profiles and assign workspaces. Profile ids start with a lowercase letter, then lowercase letters, digits, `_` or `-`.
- **Unassigned and mixed projects**: projects with no assigned workspace appear under "Unassigned". A project whose workspaces are in several profiles appears whole under "Multiple profiles", and choosing one of those profiles shows the whole project.
- **Recent**: the workspaces you opened most recently on this device. The number shown is the Recent limit, set on the Profiles screen.
- **Pinned**: workspaces you pinned, using the pin button on a workspace row or in the workspace header.
- **Filter**: the box under the chips narrows projects and workspaces by name (case-insensitive substring; a project name keeps all its workspaces). It applies on top of the selected profile, Recent and Pinned, expands what matches without changing your saved collapsed layout, and offers Clear filter when nothing matches.
- **Removing a profile** reports how many workspaces had the label cleared.

## Per device versus per host

- **Per host** (shared by every client of the daemon): the list of profiles, their names, icons and order, and their environment variables.
- **Per device**: the selected profile, the show-unassigned flag, collapsed tree nodes, the Recent limit, and the visit history that Recent uses. The filter text is per device and session only (not stored).

## Screenshots

Sample data only.

| Sidebar tree | Workspace menu | Profiles screen |
| --- | --- | --- |
| ![Sidebar tree grouped by profile](assets/screenshots/sidebar-tree.png) | ![Right click menu on a workspace](assets/screenshots/workspace-menu.png) | ![Profiles screen with assignment list](assets/screenshots/profiles-screen.png) |

<!-- TODO: capture the sidebar with the Recent chip selected (sample data only) -->
<!-- TODO: capture the sidebar with the Pinned chip selected (sample data only) -->
<!-- TODO: capture the pin button in a workspace header (sample data only) -->
<!-- TODO: capture the Profiles screen showing the Recent limit field (sample data only) -->

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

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
