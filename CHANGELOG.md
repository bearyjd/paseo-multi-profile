# Changelog

All notable user-visible changes. Format: Keep a Changelog. Versions: semver.

## [Unreleased]

- Ship playbook: the approval gate lists every commit and the files a commit touched that the final diff hides, merge commits are refused, and CI counts as green only when the `check` job of the CI workflow succeeded. Merges stay pinned to the approved base and head, also after the merge.
- Playbook scripts refuse to run when playbooks/, paseo.json, package.json, package-lock.json or tests/ differ from origin/<base> (unless allowed). This catches mistakes and edits by a branch or an agent, not a script that was itself changed to skip the check.
- Live-test playbook installs the resolved commit, never the branch name. The ref is looked up on origin first and then fetched, and a commit id origin does not have is refused. A successful restore is no longer reported as a failure, including after a restart that repeats it. The restore refuses to overwrite a plugin someone else changed, but a change made between its check and `paseo plugin update` can still be overwritten (a known limit that needs paseo support).
- Release playbook: an interrupted prepare resumes only a release pull request that matches the requested bump (one commit on the audited main that touches only package.json, package-lock.json and CHANGELOG.md), opens the pull request for a pushed branch that has none, and stops with undo steps if main moved during the prepare. The audit skips newer draft, prerelease and unpublished tags when it finds the last release.
- Playbook script results stay under 3500 characters so the plugin's 4000-character output limit cannot cut them. Credentials in URLs are hidden in a script's summary, in its output values and in what the paseo, gh, npm, git commit and git push commands it runs print. The script tests fail when jq or git is missing (set SKIP_PLAYBOOK_SCRIPTS=1 to skip on purpose), do not depend on the locale, and check that every script step has a successful run whose outputs are exactly the ones that step declares.

## [0.2.1] - 2026-12-03

- The plugin manifest lists the three screenshots as its media.
- Ship, release and live-test playbooks added.
- Playbook fixes: the critic and code-reviewer roles pin their Codex model, and rework feedback reaches the builder through rework.md.
- Release notes now come from this changelog, and the dev-latest prerelease follows main automatically.

## [0.2.0] - 2026-11-28

- Releases are automated: stable releases from v* tags, plus a rolling dev-latest prerelease.
- Profile edits are safe when several clients edit at once.
- Screenshots added to the README.
- CI runs on the dev branch; Renovate configured.
- Roadmap-feature and build-feature playbooks added.

## [0.1.1] - 2026-11-28

### New

- Sidebar view is now a collapsible tree: profile, then project, then workspace. Collapsed state is saved per device.
- Workspaces with no agents are grouped under "No agents yet" instead of disappearing from the view. A footer shows how many are shown and how many background workspaces are hidden.
- Right click or long press a workspace to move it to a profile or archive it (archiving asks for a second tap). Right click or long press a project to start a new workspace.
- Drag profiles to reorder them on the Profiles screen, or use the up and down buttons. The sidebar and New workspace field follow the order.
- Rename profiles from the Profiles screen. The internal id stays fixed, so workspaces keep their profile.
- Assign workspaces from a list on the Profiles screen, which also works on phones.
- Fix the Add profile button not responding on mobile.
- Repository cleanup: removed stray sample files that were committed by mistake in v0.1.0.

### Verified on a device

Profiles screen, add, rename, assign, drag to reorder, assigning a profile when creating a workspace, the tree, collapsing, and the right click menus.

### Not yet verified

Per-profile environment variables reaching a running agent.

### Limits

Profiles are labels on workspaces. They organize, they do not restrict access. Profile environment values are stored unencrypted on the daemon host. The plugin can see agents but not open tabs, so "No agents yet" is an approximation.

Requires Paseo 0.17.4 or later.

## [0.1.0] - 2026-11-27

First release of paseo-multi-profile.

### Included

- Profiles (Home and Work by default) that you can add, rename and remove from the Profiles screen
- Assign workspaces to a profile with one tap from the Profiles screen, or from rows in the sidebar view
- "Workspaces by profile" sidebar view with a per-device profile switcher
- Profile field on the New workspace screen
- Optional per-profile environment variables, injected into agents opened in that profile's workspaces

### Known limits

- Profiles are labels (`profile:<id>`) on workspaces. They organize, they do not restrict access.
- Profile environment values are stored unencrypted on the daemon host.
- Verified: typecheck and CI, profile and assign screens on a phone, workspace creation with the hooks installed.
- Not yet verified on a device: profile assignment from the New workspace field, and environment injection into a running agent.

Requires Paseo 0.17.4 or later.

[Unreleased]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/bearyjd/paseo-multi-profile/releases/tag/v0.1.0
