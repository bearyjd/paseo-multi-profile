# paseo-multi-profile 0.3.0

Split your Paseo workspaces into profiles (for example "home" and "work") on one daemon. Providers and models stay shared; only the workspaces are separated. Requires Paseo 0.17.4 or later.

## What is new

- **Recent and Pinned views.** The profiles sidebar now has Recent and Pinned chips next to All and your profiles. The Recent limit is 1 to 100 (default 5) and is set on the Profiles screen.
- **Pin and unpin.** Pin a workspace from its row or from the workspace header.
- **Richer workspace rows.** Rows show workspace status and project initials (project artwork where the Paseo app supports it). Projects with active subagents are marked. Text matches Paseo's own workspace rows.
- **Projects stay together.** Each project's workspaces are kept together in the sidebar and on the assignment screen, including workspaces with no agents. A project whose workspaces are in several profiles appears under "Multiple profiles"; choosing one of those profiles shows the whole project.
- **Clearer profile removal.** Removing a profile reports how many workspaces had its label cleared. If some failed, the message says the sidebar ignores the removed profile's label. A workspace carrying both a removed profile's label and a live one now belongs to the live one (sidebar, assignment screen and agent environment).
- **Accessibility.** A workspace without an indicator label no longer reads "null" to screen readers.

### Reliability fixes

- The Recent limit has its own device setting, so a bad value can no longer stop the sidebar from reading the selected profile. The Profiles screen has a reset for it.
- An older plugin version saving the selected profile no longer erases it.
- A Recent limit set on a development build is not carried over; it goes back to 5.
- The visit queue keeps the newest 100 visits, and an invalid visit history is replaced by an empty one.

### Screenshots

TODO (capture with sample data only): the sidebar with the Recent chip selected; the sidebar with the Pinned chip selected; the pin button in a workspace header; the Profiles screen showing the Recent limit field. The existing screenshots (sidebar tree, workspace menu, profiles screen) do not show these features.

## Install

```
paseo plugin install github:bearyjd/paseo-multi-profile
```

Add `--ref v0.3.0` to pin this release (the tag `v0.3.0` exists on origin; confirm the GitHub release is published before posting). Without `--ref`, the install follows the default branch. After installing, enable it under Settings > Sidebar > Sidebar view.

## Limits worth knowing

- Profiles are a view and a label, not access control. Anyone who can reach the daemon can open any workspace, and the "All" view shows everything.
- Per-profile environment variables are stored unencrypted in the daemon's plugin settings and are readable from the Profiles screen by connected clients. This is not a secret vault. Changes apply the next time an agent session opens.

## Tooling and development changes

Most of the 0.3.0 changelog covers maintainer tooling and does not change plugin behavior for users: the ship, release and live-test playbooks (approval gate, CI judging, merge pinning, credential hiding in script output, release PR review by a second model), release tooling (`release:prepare`, `release:tag`, `release:registry`), dev workflows, and script tests. See `playbooks/`, `scripts/` and `tests/`.

## Upgrade notes

The changelog lists no required upgrade steps. If the Recent limit looks wrong after updating, use the reset on the Profiles screen.

Registry note: installs through the `getpaseo/plugins` registry get this release only after the registry's pinned commit is updated.

Full changelog: CHANGELOG.md in the repository.
