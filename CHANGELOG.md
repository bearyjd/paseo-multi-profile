# Changelog

All notable user-visible changes. Format: Keep a Changelog. Versions: semver.

## [Unreleased]

## [0.4.0] - 2026-12-20

- Profiles screen: Export and Import for profiles. Export is text you copy and leaves environment values out unless you turn them on; Import checks the whole text first and applies it as Merge or Replace in one save, or not at all, and asks first when it would overwrite or delete environment values. Workspace labels and device settings are not changed.
- Profiles sidebar: a filter box above the tree narrows projects and workspaces by name (case-insensitive substring), auto-expands what matches and offers a Clear filter button when nothing matches. It applies on top of the selected profile, Recent and Pinned, and is kept per device for the session only.
- Profiles: select several workspaces on the Profiles screen and assign them to one profile, or clear their profile (with confirmation), in one action. Every change is checked against the host afterwards, failed workspaces stay selected so you can retry, and a workspace where only part of the change was applied is reported with the profiles it now has. Assigning a workspace from the sidebar no longer interleaves with an assignment in progress. Removing a profile only considers workspaces of the same host and stops assignments to it while it is removed.

## [0.3.0] - 2026-12-18

- Profiles sidebar: new Recent and Pinned views, with the Recent limit (1 to 100, default 5) set on the Profiles screen.
- Profiles sidebar: pin or unpin a workspace from its row or from the workspace header.
- Profiles sidebar: rows show workspace status and project initials (project artwork where the Paseo app supports it), projects with active subagents are marked, and the text matches Paseo's workspace rows.
- Profiles keeps each project’s workspaces together in the sidebar and assignment screen, including workspaces without agents. A project whose workspaces have several profiles appears under Multiple profiles, and choosing one of those profiles shows the whole project.
- Ship playbook: the approval gate lists every commit and the files a commit touched that the final diff hides, merge commits are refused, and CI counts as green only when the `check` job of the CI workflow succeeded. The merge is pinned to the approved head, and it refuses a pull request that was retargeted before the merge call. A retarget in the instant between that check and the merge cannot be prevented (gh pr merge has no base precondition); the check afterwards then reports that the merge went into another branch. The gate also shows the number of commits, with a note when the list is cut; the list of hidden files is cut the same way. Paths are read NUL separated, so a secret file inside a directory with a tab, newline or double quote in its name is still caught (a path with a tab or newline is refused outright). The pushed commit is the verified one, pushed by id, and a retry accepts only a commit with the approved message. A very long list of failed CI jobs is clipped so the result line stays parsable. The snapshot also catches a secret that a type change hid (a symlink made a regular file and restored), and text with credentials in URLs is hidden before it is clipped (a cut between a credential and its @host used to leave a part of it).
- Playbook scripts refuse to run when playbooks/, paseo.json, package.json, package-lock.json or tests/ were changed in the checkout since it left origin/<base> (unless allowed; tracked changes and untracked files that are not ignored count, ignored files do not). The steps that run branch code before anything is approved (ship preflight, check, snapshot and the live-test ref resolution) compare with the tip of origin/<base>, so code the base has since withdrawn cannot run. The steps that wait on long human or CI time (publish, wait-ci, merge-pr and the live-test install and restore) compare with the fork point, so only what the checkout itself changed counts and other work landing on the base during a long run, such as a release, does not stop it. This catches mistakes and edits by a branch or an agent, not a script that was itself changed to skip the check.
- Live-test playbook installs the resolved commit, never the branch name. The ref is looked up on origin first and then fetched, and a commit id origin does not have is refused. A successful restore is no longer reported as a failure, including after a restart that repeats it. A commit id that exists only in the workspace (never pushed to a branch of origin) is refused; a tag on origin is accepted even when no branch contains its commit (the tag is fetched by name), a raw commit id still needs a branch. A restore refused because those files were edited in the workspace meanwhile changes nothing: the message says the plugin MAY still run the test commit, prints what `paseo plugin ls` reports (read only), and gives the command to restore by hand together with the check to make first. The restore refuses to overwrite a plugin someone else changed, but a change made between its check and `paseo plugin update` can still be overwritten (a known limit that needs paseo support).
- Release playbook: an interrupted prepare resumes only a release pull request that matches the requested bump (one commit on the audited main whose package.json, package-lock.json and CHANGELOG.md equal what prepare writes from the audited files, only the release date free), opens the pull request for a pushed branch that has none, and, for a fresh prepare, stops with undo steps if main moved during it (a resumed prepare is not re-checked afterwards). The undo it prints after a failed verification deletes the remote branch only with a lease on the commit this run prepared and the local branch only if it still points at that commit; the undo printed when the push itself fails deletes the local branch without that condition, so check it has not moved first. Prepare also refuses a version whose tag exists locally or on origin on every path (a fresh prepare, adopting a pull request, opening the pull request of a pushed branch), refuses when 1000 or more pull requests that target main are open (the list could hide an older release pull request), and requires the file modes of package.json, package-lock.json and CHANGELOG.md to equal the audited main's. The audit finds the last release from the published stable releases of origin's repository (one paginated query), however many newer draft, prerelease or unpublished tags there are, and the pull request calls name that repository.
- Playbook script results stay under 3500 bytes, so the plugin's limit (the last 4000 UTF-16 units of output, never more than the bytes) cannot cut them, even with emoji in file names or commit subjects. Credentials in URLs are hidden in a script's summary, in its output values and in what the paseo, gh, npm, git commit and git push commands it runs print, and everything any command in a script writes to stderr is filtered the same way (asynchronously, so the last lines can arrive just after the script exits).
- The ship and release scripts read the repository from the origin remote, pass it to every gh call with --repo, and refuse to run when GH_REPO names another repository, so CI and the merge can no longer act on a fork's pull request with the same number. CI is judged by the required check run, matched by its display names (a check run named check in the workflow named CI) with no lookup of the workflow file, so another workflow that reuses those names could satisfy it (a known limit). Every entry of the pull request's check list is counted: a failing or running check from another provider keeps CI red or pending, and an entry of unknown shape never counts as passed. The merge looks at CI again right before merging. The repository of origin is recorded at the approval (approved_repo) and publish and merge refuse when origin points to another repository by then (for example a fork). The release playbook records it the same way when prepare opens or adopts the pull request, and its merge refuses when origin points elsewhere by then. The release prepare step refuses to run unless the checkout is on main (or on the release branch left by an interrupted prepare, see below), and, before it imports any helper from scripts/lib, unless scripts/, package.json and package-lock.json equal the audited main (no edit, untracked or ignored file in the working tree; a deliberately malicious helper that is part of the audited main itself, a change that was staged and then undone in the working tree, or a file hidden with git update-index --skip-worktree or --assume-unchanged, is not detected).
- Playbook script fixes: the repository check reads the origin URL the way the release helper does (a user name or token in an https URL is accepted and never printed, a push URL that names another repository is refused, GH_REPO is compared without regard to case). The live-test install step gets the ref that was requested, so a commit that only a tag on origin holds can be installed after it was resolved (a raw commit id still needs a branch, and a tag that moved is refused), through one function shared with the resolve step. A tag deleted on origin and made again under a name that git cannot keep next to the old one (build, then build/next) resolves on the same checkout. A refused restore shows only the entry of the plugin, found by its id, with credentials hidden before the text is cut, and says plainly when the lookup failed. The snapshot and release preflight shrink their budgets by the size of the serialized result, so file names and notes made of backslashes and double quotes no longer make them stop. A release prepare restarted from a checkout left on a release/v<version> branch (clean tree, tip a single commit on the audited main) returns to main first, before anything is read from the checkout, and goes on; any other state is refused.
- Profiles sidebar: the Recent limit is now stored in its own device setting, so a bad value can no longer stop the sidebar from reading the selected profile, the Profiles screen offers a reset for it, and an older plugin version saving the selected profile no longer erases it. A limit set on a development build is not carried over and goes back to 5. Visits that could not be saved yet still show in Recent; that queue keeps only the newest 100 visits. If resetting the Recent limit fails, the Profiles screen shows the error and ignores a second press while a reset runs. A failed request for an older page of workspaces no longer interrupts pin buttons that a newer update already replaced. Removing a profile reports how many workspaces had the label cleared; if clearing failed for some, the message says the sidebar ignores the label of a removed profile, and that a project shows under the profile its workspaces still carry (the cleaned workspace may carry another), under Multiple profiles when they carry several, or under Unassigned when none carries one. A workspace that carries the label of a removed profile and of a live one now belongs to the live one in the sidebar, the assignment screen and the environment given to its agents. A visit history whose stored data is invalid is replaced by an empty one so visits can be saved again (one that cannot be read at all is retried every few seconds), pin buttons no longer keep a record of every update after a snapshot has loaded, and a workspace without an indicator label no longer reads "null" to screen readers.
- Release playbook: the tag step takes the repository and the merge commit approved earlier and tags that commit, so a changed origin or a pull request looked up later cannot redirect the tag. The checks of main in prepare and preflight read `refs/remotes/origin/main` after fetching into it, so a local tag or branch named origin/main cannot stand in for it. In the CI check, a finished entry passes only with a SUCCESS, NEUTRAL or SKIPPED result (a required check needs SUCCESS), so an entry with no conclusion or an unfamiliar one keeps CI from being green (a failed entry with an empty name is shown as "unnamed check"). Credential hiding in URLs ignores the case of the scheme (https, http, ssh), covers ssh:// user info, and is applied to the names of failed checks before they are cut for display. The shell and JavaScript parsers of the origin URL accept the same URLs (including ssh://, an explicit :443 port, a trailing slash and an upper-case .GIT suffix), and a test compares them.
- Release tooling: `release:prepare` requires the remote release branch to be absent when it pushes, prepare and tag ignore git's automatic tag following, and `release:registry` rejects the id of an annotated tag object and suggests the commit it points at.
- Dev workflows: a manual run of Dev release or Dev sync on the wrong branch is refused, Dev sync checks the commit that is actually published, and file names in the registry listing's media entries are URL-encoded.
- The script tests build the environment of the harness from an allowlist and unset every GIT_* variable, so GIT_DIR, GIT_WORK_TREE or GIT_INDEX_FILE set by a hook or a wrapper cannot send the harness's reset, clean and branch deletes to the caller's repository (the harness also refuses to reset anything but its own throwaway clone). The commit that sets up the caller's sentinel repository ignores the caller's git configuration (a global commit.gpgSign=true no longer stops it), and the environment allowlist keeps LD_LIBRARY_PATH and DYLD_LIBRARY_PATH. They kill a hung harness after a timeout, fail when jq or git is missing (set SKIP_PLAYBOOK_SCRIPTS=1 to skip on purpose), do not depend on the locale, run with pipefail so a failing producer fails its assertion, avoid GNU-only sed -i and 0,/ addresses (a test checks the harness and the scripts), assert the parsed outcome and ci_result of the CI cases, and check that every script step has a successful run whose outputs are exactly the ones that step declares. The environment is built by a small module that is unit tested, so the whole harness runs once.
- Release playbook: a second model reviews the release pull request (the one release commit, against its parent) while CI runs. A script step refuses a blank review or one that is neither No objections alone on one line (case, at most one trailing full stop or exclamation mark, and surrounding bold, italic, heading or quote markers are ignored) nor a numbered list, and re-runs the review. Every marker line of the list must carry text, and a No objections line among the items is refused. The reviewer is asked for at most 20 numbered objections of at most 600 characters each, because the plugin passes the review as one environment variable and one of about 128 KiB cannot start the step (guidance in the prompt, not enforced by the check). The merge gate shows the review, its verdict and whether CI was verified or the pull request was already merged.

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

[Unreleased]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/bearyjd/paseo-multi-profile/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/bearyjd/paseo-multi-profile/releases/tag/v0.1.0
