# paseo-multi-profile

A [Paseo](https://paseo.sh) plugin that separates workspaces into profiles (for example **home** and **work**) on a single daemon. Providers and models are shared; workspaces are not.

- **Sidebar view** "Workspaces by profile": group by profile, switch between one profile or all. The choice is per device.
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

- **Stable:** bump `version` in `package.json`, merge to `main`, then push a matching tag, for example `git tag v0.2.0 && git push origin v0.2.0`. The Release workflow runs the checks, confirms the tag matches `package.json` and is on `main`, and publishes a GitHub Release with notes generated from merged PRs.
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
