# Launch fact sheet: paseo-multi-profile 0.3.0

Every claim below comes from a file in this repo. Source paths are relative to the repo root. Nothing here has been checked against a running Paseo.

## 1. What the plugin does

If you use Paseo with many projects, this plugin lets you split your workspaces into profiles, for example "home" and "work", on one Paseo daemon. Providers and models are shared by all profiles. Only the workspaces are separated. A new sidebar view, "Workspaces by profile", shows a collapsible tree (profile, then project, then workspace) and can filter to one profile. Optionally, each profile can carry environment variables (for example a different API key) that are added to agents started in that profile's workspaces.

Sources: README.md (intro), OVERVIEW.md (first two paragraphs).

## 2. Features

- Sidebar view "Workspaces by profile": tree of profile, project, workspace; collapsed state saved per device. Source: OVERVIEW.md; client/sidebar-view.tsx; index.client.tsx (`addSidebarView`, id `by-profile`).
- Profile switcher: chips for All, Recent, Pinned and each profile; choice is per device. Source: client/sidebar-view.tsx (Chip lines ~645-651); shared/profiles.ts (`activeSettings`, scope device).
- Projects with workspaces in several profiles show whole under "Multiple profiles"; projects with no assignment show under "Unassigned". Source: OVERVIEW.md; CHANGELOG.md 0.3.0 bullet 4.
- Workspaces with no agents are still listed ("No agents yet" group in 0.1.1; 0.3.0 keeps each project's workspaces together). Source: CHANGELOG.md 0.1.1, 0.3.0.
- Recent view with a limit of 1 to 100 (default 5), set on the Profiles screen. Source: CHANGELOG.md 0.3.0 bullet 1; shared/profiles.ts (`recentSettings`, `MAX_RECENT_WORKSPACES`, `DEFAULT_RECENT_LIMIT`).
- Pinned view; pin or unpin from a workspace row or the workspace header. Source: CHANGELOG.md 0.3.0 bullet 2; client/pin-buttons.ts ("Pin workspace" / "Unpin workspace").
- Rows show workspace status and project initials; projects with active subagents are marked. Source: CHANGELOG.md 0.3.0 bullet 3; client/sidebar-view.tsx ("Active subagents" hint).
- Right click or long press a workspace to move it to a profile or archive it (archive needs a second tap); right click or long press a project to start a new workspace. Source: OVERVIEW.md; CHANGELOG.md 0.1.1.
- Profiles screen (sidebar header item "Profiles"): add, rename, remove, reorder (drag or up/down buttons), assign workspaces from a list (works on phones). Home and Work exist by default. Source: OVERVIEW.md Setup; CHANGELOG.md 0.1.1; index.client.tsx; shared/profiles.ts (default profiles).
- Removing a profile reports how many workspaces had the label cleared. Source: CHANGELOG.md 0.3.0 bullet 11 (the Recent-limit / removal bullet).
- New workspace field "Profile", defaulting to the profile the device is viewing; has a "No profile" option. Source: OVERVIEW.md; client/new-workspace.tsx; server/profiles.ts (`workspace.create.after` hook).
- Optional per-profile environment variables, optionally limited to listed providers, injected when an agent opens in that profile's workspace. Source: shared/profiles.ts (`env`, `envProviders`); server/profiles.ts (`agent.open.before` hook); OVERVIEW.md.
- Profile edits are safe when several clients edit at once. Source: CHANGELOG.md 0.2.0; shared/profiles.ts (`assignmentPlan` comments).
- Manifest id `paseo-multi-profile`, name "Multi profile", with icon and three screenshots (sidebar-tree, workspace-menu, profiles-screen). Source: paseo-plugin.json; assets/screenshots/.
- Privacy: sends nothing to any other service and downloads nothing. Source: OVERVIEW.md.

## 3. What changed in 0.3.0 (released 2026-12-18)

User-facing, from CHANGELOG.md:
- New Recent and Pinned views in the profiles sidebar; Recent limit 1 to 100, default 5.
- Pin or unpin a workspace from its row or the workspace header.
- Rows show workspace status and project initials (project artwork where the Paseo app supports it); projects with active subagents are marked; text matches Paseo's workspace rows.
- Each project's workspaces stay together in the sidebar and assignment screen, including workspaces without agents. Mixed-profile projects appear under Multiple profiles; choosing one of those profiles shows the whole project.
- Reliability: the Recent limit has its own device setting, so a bad value cannot stop the sidebar reading the selected profile; the Profiles screen has a reset for it; an older plugin version saving the selected profile no longer erases it; a limit set on a development build is not carried over (goes back to 5); the visit queue keeps the newest 100 visits; an invalid visit history is replaced by an empty one.
- Removing a profile reports how many workspaces were cleared; if some failed, the message says the sidebar ignores the removed profile's label. A workspace carrying a removed profile's label and a live one now belongs to the live one (sidebar, assignment screen, agent environment).
- Accessibility: a workspace without an indicator label no longer reads "null" to screen readers.

Maintainer-facing (not plugin behaviour for end users): the large majority of the 0.3.0 changelog covers the ship, release and live-test playbooks (approval gate, CI judging, merge pinning, credential hiding in script output, release PR review by a second model), release tooling (`release:prepare`, `release:tag`, `release:registry`), dev workflows, and the script tests. These are in `playbooks/`, `scripts/` and `tests/`, not in the shipped plugin hooks or UI. Do not present them as user features.

## 4. Install and requirements

- Requires Paseo 0.17.4 or later. Source: paseo-plugin.json (`requirements.paseo: ">=0.17.4"`); OVERVIEW.md; CHANGELOG.md 0.1.0/0.1.1.
- SDK: `@getpaseo/plugin` 0.17.4 (devDependency, exact). Source: package.json.
- Install: `paseo plugin install github:bearyjd/paseo-multi-profile`. Source: README.md.
- Pin a stable version: add `--ref v0.2.0` (README example; `--ref v0.3.0` works as a tag: it exists on origin, checked with git ls-remote). Without `--ref`, install follows the default branch. Dev build: `--ref dev-latest`.
- After install, enable under Settings > Sidebar > Sidebar view. Profiles item appears in the sidebar header. Source: README.md; OVERVIEW.md.
- Registry: the repo says a registry (`getpaseo/plugins`) pins one commit per plugin and a release does not reach registry installs until the pin is updated. Source: README.md Releases step 5. Whether 0.3.0 is currently in the registry is not stated.
- License: MIT. Source: LICENSE.

## 5. What it does NOT do (limits)

- Not access control. Profiles are a view and a label (`profile:<id>`). Anyone who can reach the daemon can open any workspace, and the "All" view shows everything. Source: OVERVIEW.md Limits; README.md.
- Environment values are stored unencrypted in the daemon's plugin settings on the host; clients connected to the daemon can read them on the Profiles screen; they are passed to the agent provider process, so programs it runs can read them. Not a secret vault. Source: OVERVIEW.md; CHANGELOG.md 0.1.0.
- Environment changes apply the next time an agent session opens (not to running agents). Source: OVERVIEW.md.
- Per device versus per host:
  - Per host (shared by all clients of the daemon): the list of profiles, names, icons, order, env. Source: shared/profiles.ts (`profilesSettings`, scope "host").
  - Per device: selected profile, show-unassigned flag, collapsed tree nodes, Recent limit, visit history (what Recent uses). Source: shared/profiles.ts (`activeSettings`, `recentSettings`, `workspaceHistorySettings`, scope "device").
  - Pinned storage scope: not confirmed (client/pin-buttons.ts uses workspace-level updates; not traced). See open questions.
- Providers and models are shared across profiles; only workspaces are separated. Source: OVERVIEW.md.
- "No agents yet" was described in 0.1.1 as an approximation because the plugin sees agents but not open tabs. Whether this still applies in 0.3.0 is not stated. Source: CHANGELOG.md 0.1.1.
- Profile id format: lowercase letter first, then lowercase letters, digits, `_` or `-`. Source: shared/profiles.ts (`ProfileSchema`).
- A workspace carries one profile; if two clients assign at once and two labels end up on it, the first label whose profile still exists wins. Source: shared/profiles.ts; server/profiles.ts.

## 6. Difference from the separate paseo-users plugin

Not stated in the repo. A search of the repo (excluding node_modules) for "paseo-users" found nothing.

## 7. Open questions (could not verify)

- Does per-profile environment injection reach a running agent end to end? 0.1.0 and 0.1.1 list it as "not yet verified"; the 0.3.0 changelog does not say it was later verified.
- Was 0.3.0 verified on a device (phone and desktop)? 0.1.1 lists what was verified; 0.3.0 has no such section.
- Are the current screenshots in assets/screenshots/ from 0.3.0? None show Recent or Pinned views. TODO for launch posts: capture the sidebar with the Recent chip selected, with the Pinned chip selected, the pin button in a workspace header, and the Profiles screen Recent limit field (sample data only).
- Is 0.3.0 pinned in the `getpaseo/plugins` registry yet? Not stated.
- Scope of the pinned-workspace data (per device or per host).
- The tag `v0.3.0` exists on origin (checked). Whether the GitHub release page is published was not checked.
- Relationship to paseo-users: see section 6.
