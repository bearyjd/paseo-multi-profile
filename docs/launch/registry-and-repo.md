# Registry listing and GitHub repo settings (draft)

Source of facts: docs/launch/facts.md, paseo-plugin.json, scripts/lib/registry-listing.mjs. Nothing here has been submitted or changed.

## (a) Plugin registry listing

What the repo shows the registry expects (scripts/lib/registry-listing.mjs, README.md Releases step 5): a record in `getpaseo/plugins` at `plugins/bearyjd/paseo-multi-profile.json` with `id` (`<owner>/<manifest id>`), `artifact` (git remote and pinned commit), `repository` (url and commit) and `listing.media` (screenshots as raw.githubusercontent.com URLs pinned to the commit). The code says the rest of the record, "categories, dates", is left as it is. The repo does not define the category list, keyword field or any title/description fields beyond what is in `paseo-plugin.json`. So only the text below is supported by the repo; categories and keywords are left as a TODO rather than guessed.

- Title: Multi profile (from `paseo-plugin.json` name; id `paseo-multi-profile`)
- One-line description (109 characters, a shortened form of the manifest description):
  `Split Paseo workspaces into profiles such as home and work on one daemon, with optional per-profile env vars.`
- Long description (2 sentences):
  Split your workspaces into profiles such as "home" and "work" on one Paseo daemon, and browse them in a "Workspaces by profile" sidebar view with Recent and Pinned views. Providers and models stay shared across profiles; each profile can optionally carry environment variables that are added to agents started in its workspaces.
- Limits worth stating in the listing if the format allows: profiles are a view and a label, not access control; environment values are stored unencrypted on the host. Requires Paseo 0.17.4 or later. License MIT.
- Categories / keywords: TODO (owner). Check the `getpaseo/plugins` README and an existing plugin record for the allowed values before filling these in. Do not invent them.
- Media: the three screenshots in the manifest (sidebar-tree, workspace-menu, profiles-screen). TODO: none show Recent or Pinned. Capture the sidebar with the Recent chip selected and with the Pinned chip selected (sample data only) if the listing should show 0.3.0 features; screenshots must stay under `assets/screenshots/*.png` to pass the media check.

## (b) GitHub repo settings (suggested)

- Description (under 120 characters): `Paseo plugin: split workspaces into profiles such as home and work on one daemon, with optional per-profile env vars.` (check the length when pasting; GitHub allows 350)
- Homepage: TODO (owner). No project site exists in the facts. Options: leave blank, or use the `getpaseo/plugins` registry page once the listing is merged. Do not point it at an unverified URL.
- Topics (8): `paseo`, `paseo-plugin`, `plugin`, `workspaces`, `profiles`, `multi-profile`, `developer-tools`, `typescript`
  - TODO (owner): confirm `typescript` (the facts mention `.ts`/`.tsx` sources and an `@getpaseo/plugin` SDK, so likely) and whether `paseo-plugin` is already a topic other plugin repos use.

## (c) Manual steps still needed (each needs the owner)

- [ ] Owner: the tag `v0.3.0` exists on origin (checked with git ls-remote); confirm the GitHub release itself is published.
- [ ] Owner: run `npm run release:registry -- <release merge sha>` and open the pull request on `getpaseo/plugins` changing `plugins/bearyjd/paseo-multi-profile.json` (or file a submission issue per its README). The command submits nothing itself.
- [ ] Owner: check whether 0.3.0 is currently pinned in the registry (not stated in the repo).
- [ ] Owner: fill in registry categories/keywords after reading the registry README.
- [ ] Owner: capture new screenshots for Recent view, Pinned view, the pin button in a workspace header and the Profiles screen Recent limit field (sample data only), then add them to `paseo-plugin.json` `media`.
- [ ] Owner: verify 0.3.0 on a phone and a desktop, and verify per-profile environment injection reaches a running agent (both listed as unverified in the facts) before claiming either publicly.
- [ ] Owner: decide how to describe the relationship to the separate `paseo-users` plugin; the repo says nothing, so nothing is claimed here.
- [ ] Owner: set the repo description, homepage and topics in GitHub settings.
- [ ] Owner: review the final text for tone, then publish or post it. Nothing has been posted.
