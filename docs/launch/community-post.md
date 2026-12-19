# Community post draft: paseo-multi-profile 0.3.0

## Post (about 190 words)

**Title:** Multi profile: split a crowded Paseo sidebar into profiles

If you run Paseo with many projects, the sidebar gets long fast, and work and personal projects end up in the same list.

Multi profile is a plugin that lets you group your workspaces into profiles (Home and Work exist by default) on a single Paseo daemon. A new sidebar view, "Workspaces by profile", shows a collapsible tree of profile, project and workspace. You can filter to one profile, or use the Recent and Pinned views. You can move a workspace to a profile with a right click or long press. Optionally, a profile can carry its own environment variables, such as a different API key, which are added to agents started in that profile's workspaces.

One limit: profiles are a view and a label, not access control. Anyone who can reach the daemon can still open any workspace, and the "All" view shows everything. Providers and models are shared by all profiles.

Install (needs Paseo 0.17.4 or later):

    paseo plugin install github:bearyjd/paseo-multi-profile

Then enable it under Settings > Sidebar > Sidebar view.

I would like feedback on the Recent and Pinned views in 0.3.0, and on how you would group your own projects.

TODO screenshot: the sidebar tree with the Recent chip selected, using sample data only.

## Chat version (2 sentences)

I made a Paseo plugin, Multi profile, that splits a long sidebar into profiles such as Home and Work (it needs Paseo 0.17.4 or later; install with `paseo plugin install github:bearyjd/paseo-multi-profile`). It is a view and a label, not access control, and I would like feedback on the new Recent and Pinned views.
