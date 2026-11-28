# Plan v3 = plan-v2 + this delta (reconciliation of critic round 2). Verified by me: settings server API has read/subscribe only, no logger (contracts.d.ts:32-48); parentAgentId only on after/event payloads (lifecycle.d.ts:120-132); workspaceDirectory optional (messages.d.ts:10074).
1 CRITICAL ACCEPT. Probe = dev-only plugin build. Step 0: stamp returned `metadata` with observed config.{provider,model,modeId,thinkingOptionId,cwd}, Object.keys(request), and console.error lines; record whether stamped metadata is readable (list_agents / agent.create.after / UI) and where console output lands. If neither is readable -> STOP, re-plan. Throw/timeout outcomes observed by a human in the UI (stated in plan). "Temp setting write" removed.
2 HIGH ACCEPT. Probe branch table adds: returned model/modeId takes effect?; bogus model rejected how?; empty config.model filled from daemon config.json defaults?; hook runs on UI/CLI/MCP?; create.before vs open.before(reason create) order; worktree cwd vs workspaceDirectory; provider in "provider/model" form?; row "none fits -> stop". Decision F ordering check restored.
3 HIGH ACCEPT. Page workspaces.list to completion within the deadline; skip entries without workspaceDirectory; probe default page size/latency. Cache REJECTED (scope + correctness risk); keep early return + deadline only. Latency measured in probe decides if acceptable; else restrict to ref(id).refresh() paths.
4 HIGH ACCEPT. Resolve profile also from workspace metadata `multi-profile.id` where available (probe: does create.before metadata/workspace expose it); else document "first agent in a New-workspace-created workspace gets no defaults".
5 HIGH ACCEPT. Parent-agent spawns NOT detectable in create.before; stated openly. Mitigation: applied defaults recorded in metadata; permissive warning in editor. Reopen decision H3 (permissive modes) with the human.
6 HIGH ACCEPT. Use z.record(z.string(), PerProviderSchema.catch({})).optional() so one bad entry cannot invalidate settings (status "invalid" disables env injection for all). Test with malformed record in S1.
7 ACCEPT. Drop "measured in probe". Document loss on older bundles; manual test = install previous release on second client.
8 ACCEPT. Only internal is detectable (agent-types.d.ts:499); background is not. Say so.
9 ACCEPT. S1 is dormant until S2; put minimal README warning in S1.
10 ACCEPT. profilesEqual sorts keys (+test).
11 ACCEPT. No apply-time validation in hook; daemon rejection behaviour tested in probe (bogus model).
12 ACCEPT. Constant for metadata key "multi-profile.applied"; small JSON-safe value.
LOW: hook tests need a new fake-server harness (no server tests exist); do not commit untracked playbooks/.
