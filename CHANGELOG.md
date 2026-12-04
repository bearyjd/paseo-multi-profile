# Changelog

All notable user-visible changes. Format: Keep a Changelog. Versions: semver.

## [Unreleased]

- Profiles keeps each project’s workspaces together in the sidebar and assignment screen, including workspaces without agents.

- Ship playbook: the approval gate lists every commit and the files a commit touched that the final diff hides, merge commits are refused, and CI counts as green only when the `check` job of the CI workflow succeeded. The merge is pinned to the approved head, and it refuses a pull request that was retargeted before the merge call. A retarget in the instant between that check and the merge cannot be prevented (gh pr merge has no base precondition); the check afterwards then reports that the merge went into another branch. The gate also shows the number of commits, with a note when the list is cut. Paths are read NUL separated, so a secret file inside a directory with a tab, newline or double quote in its name is still caught (a path with a tab or newline is refused outright). The pushed commit is the verified one, pushed by id, and a retry accepts only a commit with the approved message. A very long list of failed CI jobs is clipped so the result line stays parsable.
- Playbook scripts refuse to run when playbooks/, paseo.json, package.json, package-lock.json or tests/ were changed in the checkout since it left origin/<base> (unless allowed). Only what the checkout itself changed counts, so other work landing on the base during a long run, such as a release, does not stop it. This catches mistakes and edits by a branch or an agent, not a script that was itself changed to skip the check.
- Live-test playbook installs the resolved commit, never the branch name. The ref is looked up on origin first and then fetched, and a commit id origin does not have is refused. A successful restore is no longer reported as a failure, including after a restart that repeats it. A commit id that exists only in the workspace (never pushed to a branch of origin) is refused. A restore refused because those files were edited in the workspace meanwhile leaves the plugin on the test commit and prints the command to restore it by hand. The restore refuses to overwrite a plugin someone else changed, but a change made between its check and `paseo plugin update` can still be overwritten (a known limit that needs paseo support).
- Release playbook: an interrupted prepare resumes only a release pull request that matches the requested bump (one commit on the audited main whose package.json, package-lock.json and CHANGELOG.md equal what prepare writes from the audited files, only the release date free), opens the pull request for a pushed branch that has none, and stops with undo steps if main moved during the prepare. The audit finds the last release from the published stable releases of origin's repository (one paginated query), however many newer draft, prerelease or unpublished tags there are, and the pull request calls name that repository.
- Playbook script results stay under 3500 characters so the plugin's 4000-character output limit cannot cut them. Credentials in URLs are hidden in a script's summary, in its output values and in what the paseo, gh, npm, git commit and git push commands it runs print, and everything any command in a script writes to stderr is filtered the same way (asynchronously, so the last lines can arrive just after the script exits). The script tests run with the PLAYBOOK_*, GH_* and GITHUB_* variables removed (so shipping with allow_script_changes=yes still passes), kill a hung harness after a timeout, and fail when jq or git is missing (set SKIP_PLAYBOOK_SCRIPTS=1 to skip on purpose), do not depend on the locale, and check that every script step has a successful run whose outputs are exactly the ones that step declares.
- Release playbook: a second model reviews the release pull request (the one release commit, against its parent) while CI runs. A script step refuses a blank review or one that is neither exactly No objections nor a numbered list, and re-runs the review. The merge gate shows the review, its verdict and whether CI was verified or the pull request was already merged.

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
