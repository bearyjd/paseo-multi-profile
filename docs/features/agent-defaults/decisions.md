# Feature: Profile-scoped agent defaults (accepted design choices)
Repo: /home/user/workspace/paseo-multi-profile. Requires Paseo >=0.17.4. SDK types: node_modules/@getpaseo/plugin, @getpaseo/protocol.

Feasibility (from .d.ts only, nothing run live): server hook `agent.create.before` (lifecycle.d.ts:150-155,225-227) can change AgentSessionConfig provider/model/modeId/thinkingOptionId (agent-types.d.ts:475-499). Existing `agent.open.before` (server/profiles.ts:223-232) only changes env and fires on resume/refresh/import. `agent.create.before` has no workspaceId, only config.cwd. useComposer() (composer.d.ts:23-64) can seed a draft composer; New workspace screen has no provider/model field (cannot be defaulted). Built-in AgentProfileSchema exists (agent-profile.d.ts:11-23): do not name fields to collide.
Main risk: composer may pre-fill model before the hook runs, making fill-only never trigger. Unverified.

ACCEPTED:
A. Optional `agentDefaults` object in ProfileSchema (shared/profiles.ts:70-79), `.optional()`, no default({}); unset stays absent so profilesEqual (JSON.stringify, :163) is stable. Field names mirror AgentSessionConfig: provider, model, modeId, thinkingOptionId. Settings stay version 1.
B. Fields: provider, model, modeId, thinkingOptionId. No providerOptions/systemPrompt.
C. Fill only unset fields (config.model ?? default); never override a user choice. HUMAN DECISION: plan a verify-first Slice 0 that checks in a live Paseo whether config.model/modeId are empty for an untouched composer; plan branches: server fill-only, or add a composer seed fallback.
D. Find profile by matching config.cwd to a workspace via PaseoApi and reading its `profile:<id>` label (shared/profiles.ts:112-116). Fail soft: no match -> change nothing. Covers UI, CLI, MCP agents. Skip config.internal/background agents. Apply on create only, not resume.
E. Validate on save in Profiles screen against provider model list where obtainable (else free-text v1); at apply time skip any invalid field or missing provider; never block agent creation; hooks must not throw.
F. Apply envProviders against the final provider after defaults (verify hook ordering of create.before vs open.before).
G. UI: extend client/manage.tsx profile editor next to env fields. Composer pill deferred.
H. Stay in 0.17.4 API, no deprecated before/on aliases, no secrets, no network. Update README.md, OVERVIEW.md, paseo-plugin.json description. Keep merge logic as pure function in shared/ for tests (tests/profiles.test.ts exists per recommender; verify).
HUMAN DECISION on mode: allow any valid modeId including permissive ones, but Profiles screen shows a warning when the mode is more permissive than default (repo rule: humans answer permission requests).
Open items needing a live Paseo: (1) is config.model empty untouched; (2) downgrade behaviour of older plugin reading new field; (3) cwd->workspace lookup API and worktree cwd matching.

## AMENDMENTS (accepted by human, this session)
- Supersedes A/B: no `provider` field. agentDefaults is a per-provider record: {providerId: {model?, modeId?, thinkingOptionId?}}; applied only to the provider the caller already chose.
- Settings stay version 1 with optional field; downgrade data loss documented in README and measured in the probe.
- If the composer pre-fills the model, UI-created agents are out of scope (documented); CLI/MCP still covered. No composer-seed slice.
- Plan: /tmp/pad/plan-v2.md; critique of v1: /tmp/pad/critique.md.
- Permissive modes: keep any-mode allowed; editor warning + metadata record (human accepted).
