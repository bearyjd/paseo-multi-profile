# Plan v2: Profile-scoped agent defaults (reconciled against critique.md)
Verified this session: agent.create.before request = {config, env?, metadata?}; NO workspaceId (node_modules/@getpaseo/plugin/dist/server/lifecycle.d.ts:150-155). agent.open.before request HAS workspaceId, labels, provider, cwd, reason (lifecycle.d.ts:64-86) but no model/mode/thinking, so model defaults can only be applied in create.before. AgentSessionConfig: provider required, model/modeId/thinkingOptionId optional, internal? (protocol/dist/agent-types.d.ts:475-499). Existing code: server/profiles.ts:28-38 (open.before env), shared/profiles.ts:12-22 ProfileSchema, :105 profilesEqual.

## Reconciliation of critique
C1 ACCEPT. Drop `provider` from agentDefaults. Fields: model, modeId, thinkingOptionId, applied only to the provider the user/caller already chose. Model ids are provider-specific, so store defaults PER PROVIDER: agentDefaults: record<providerId, {model?,modeId?,thinkingOptionId?}>. (Replaces decisions A/B "provider" field; needs human OK.)
C2 ACCEPT. Slice 0 becomes a write-probe: hook returns a config with a sentinel modeId/model and we observe the created agent; also probes throw and a 5s sleep. Output = observation table committed to docs/features/.../probe.md. Exhaustive branches incl. "none fits -> stop, re-plan". Plugin has no logger: record observations via agent.metadata (returned metadata, readable in agent list) or a temp setting write.
C3 ACCEPT. Drop Slice 3B composer seed entirely; deferred. UI agents get defaults only if probe shows config.model empty for untouched composer; otherwise UI unsupported, documented.
H1 ACCEPT. Workspace match: exact normalized cwd == workspaceDirectory against workspaces.list; zero or >1 matches (or >1 distinct profiles) -> apply nothing. Newly created workspace race: if no profile label yet, apply nothing (documented). Longest-prefix removed (worktrees decided by probe step).
H2 ACCEPT. Early return if no profile has agentDefaults (no list call). Overall deadline (default 1500ms, Promise.race) for the whole hook; on deadline apply nothing. Use list filters (not includeInternal/background); if result paginated or truncated -> apply nothing. Cache profile->dir lookups briefly.
H3 ACCEPT partly. Skip config.internal and agents with parentAgentId-spawned creates when detectable (probe); permissive-mode warning stays on the Profiles screen; also record applied defaults in create metadata ("multi-profile.applied") so it is auditable. Human decision on permissive modes stands.
H4 ACCEPT. Keep field optional, version 1; README warns that older clients drop it on save; probe step 7 measures. Consider bumping settings version only if probe shows data loss is silent (human decision).
H5 ACCEPT. Merge schema slice with first behaviour slice (pure logic + tests + hook together), so nothing ships untested.
H6-H8 ACCEPT as folded into: slice order below, hook never throws, docs last.
Rejected: none outright; open human decisions listed below.

## Slices (each its own PR, CI green: npm run typecheck && npm test, CI client grep, manifest check)
S0 probe (no merged code; temp branch). Gate: human reads probe.md, picks branch.
S1 schema + pure fns + server hook + tests: agentDefaults per-provider record, normalize, mergeAgentDefaults (fill-only, same provider only), matchWorkspaceByCwd (exact, unique), deadline helper; hook with fake-server tests (no match, internal, list throws, timeout, several matches, success). envProviders unchanged (open.before still handles env; provider is never changed so ordering issue F disappears).
S2 Profiles editor: per-provider default rows in client/manage.tsx; non-blocking validation via listModels/listModes; permissive warning (colorTier dangerous); RN primitives only.
S3 docs: README, OVERVIEW, paseo-plugin.json description; downgrade + UI-coverage limits.

## Open human decisions
1 Per-provider record instead of a single provider field (C1). 2 Settings version bump vs optional field (H4). 3 Whether UI agents are in scope if probe shows composer prefills model.
