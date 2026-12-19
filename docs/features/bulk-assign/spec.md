# Bulk assign

Status: design (revised after review), no product code yet. Applies to the Profiles screen (`client/manage.tsx`, section "Assign workspaces").

## 1. Problem

The Profiles screen assigns a workspace to a profile one row at a time: each row has one chip per profile plus None. Moving a whole project (or twenty workspaces after adding a profile) is twenty-plus taps, and on a phone each tap is a separate small target in a long list. There is also no way to see the result of a batch, because there is no batch.

Goal: pick several workspaces, choose one profile (or None), apply once, and learn exactly what happened, including when some updates fail.

## 2. Recommendation in one paragraph

Add an explicit **Select** mode to the "Assign workspaces" card, scoped to one host. In select mode each row gets a checkbox, each project header a "select all in this project" toggle, and a compact pinned action bar offers one chip per profile plus "Clear profile". Applying runs a pure, unit-tested runner (`client/bulk-assign.ts`) that, per workspace, reads the **live** labels, writes through the existing `assignProfile` path, and then **verifies the result by re-reading the workspace** (`refresh()`), never by trusting the outcome of a write call. Writes are serialized per workspace through a per-host lock shared with the sidebar and with later screen visits, with bounded concurrency across workspaces. The result is a per-workspace outcome list derived from observed final labels. Succeeded workspaces leave the selection, failed ones stay selected and are listed, so the same action retries them. `Clear profile` asks for confirmation, and every run that changed anything offers `Undo` that restores the exact previous profile labels.

Selection, run state and the undo record are screen/session state on this device. Nothing new is persisted to settings.

## 3. User-visible behaviour

### 3.1 Entering and leaving select mode

- Heading row of "Assign workspaces" gains a text button at the right: `Select`; in select mode `Done`.
- `Done` clears the selection and the last result (and the undo record, after a confirm if an undo is available: `Discard undo for the last change?`) and returns rows to the normal per-row chips. Default is not select mode, so existing behaviour is unchanged.
- In select mode the per-row chips are hidden. Each row shows its current profile as plain text (see 3.5).
- Leaving the screen discards select mode and selection. A **running** apply is not cancelled and is not forgotten: it is tracked in the per-host run registry (5.4), and reopening the screen shows `An assignment is still running (<done> of <total>).` with all chips disabled until it finishes.
- Host scoping (see 4): the card lists and acts on one host's workspaces only. When more than one host is configured (`useHosts()`), a host chooser (row of chips, labelled with `PluginHostSummary.label`, offline hosts disabled) precedes the list; the chosen host id is per-device, in-memory state. The selection, the run and the undo record are all keyed by that host id, and changing host clears the selection (confirm if a run is active: the control is disabled while a run is active on that host).

### 3.2 Selecting

- Each workspace row is one pressable target spanning the full row width, minimum height 44, with a checkbox glyph (`☐` / `☑`), the workspace title, and the current profile. Pressing the row toggles it.
- Each project header gets a pressable beside the title: `Select all` when not every selectable workspace in the project is selected, `Clear` when all are. Accessibility labels: `Select all workspaces in <project title>` / `Clear selection in <project title>`.
- Select-all acts on the workspaces listed under that project (non-background, same host). It never touches other projects.
- Summary text, always visible in select mode: `0 selected` / `1 selected` / `<n> selected`.
- A `Clear selection` text button in the bar, shown only when n > 0 (this clears the selection set only, not any profile).
- A row pressed while an apply is running is ignored, and it is exposed as `accessibilityState.disabled` with the hint `Unavailable while an assignment is running` so assistive tech announces why.

### 3.3 Applying, confirming, undoing

The pinned bar (6) contains one chip per profile in profile order (label: `Assign <n> workspaces to <profile name>`) and one chip `Clear profile` (label: `Clear the profile of <n> workspaces`). All chips are disabled (and `accessibilityState.disabled`) when n = 0 or an apply is running on this host.

- **Assign to a profile**: applies immediately, no dialog. It is recoverable by Undo (below) and by retargeting.
- **Clear profile**: never immediate. The bar swaps to an inline confirm row: `Clear the profile of <n> workspaces? This also removes <m> of them from a second profile if they have one.` (the second sentence only when some selected workspace carries two or more profile labels) with `Clear` (danger colour) and `Cancel`. Focus moves to `Cancel` (the safe default). Reason: clearing loses information a mis-tap cannot reconstruct by hand (server env injection at launch uses memberships, `server/profiles.ts`), and a mixed Home/Work selection is the case most likely to be wrong.
- **Undo**: after any run that changed at least one workspace, the result card shows `Undo`. It restores, for every workspace that run changed, the exact set of `profile:*` labels captured immediately before that workspace was written (including labels of profiles that have since been removed, because the server keeps honouring them). It is a normal run of the same runner (observe-verify, per-workspace lock, own result card), with a revalidation rule: a workspace is restored only if its current profile labels equal what this run left (target only, or empty for clear); otherwise it is reported `changed since; left as is` and not touched, so Undo never overwrites a newer change by another device. The undo record lives in per-host in-memory state of this session (not persisted, not shared across devices) and is replaced by the next run; if the app restarts it is gone, which the card states: `Undo is available until you leave this session.` Undo is itself undoable once (the restore run records its own before-labels).

While running: the bar shows `Assigning <done> of <total>…` and chips are disabled. Select-mode toggles and row presses are ignored while running.

### 3.4 Result messages (exact copy)

Shown in a result card in the main scroll content (not pinned), replacing any earlier result. `<N>` etc. are integers, `<P>` is the profile name captured at press time (a later rename does not change an existing result), titles are `title ?? name`. When two profiles share a name, chips, confirm text and messages append ` (<id>)`. Workspace identity in lists is `<project title> / <workspace title>`; if two entries still read identically, a ` (<n>)` ordinal in list order is appended.

All succeeded, assign: `Assigned <N> workspaces to <P>.` (singular: `Assigned 1 workspace to <P>.`)
All succeeded, clear: `Cleared the profile of <N> workspaces.` (singular: `Cleared the profile of 1 workspace.`)
Workspaces already in the requested state (verified against live labels) count as succeeded, with a second line `<K> already had this profile.` / `<K> already had no profile.` (omitted when K = 0). They are not written.

Partial failure (assign): headline `Assigned <S> of <T> workspaces to <P>. <F> failed.` Then `Succeeded` (first 10 plus `and <m> more`) and `Failed, still selected` lists. The failed list shows the first 5 with a `Show all <F>` toggle (every failed entry is reachable, none dropped); each entry is followed by ` - <reason>`. Both lists sit in a region with a bounded height (max 240) that scrolls internally. Footer: `Failed workspaces are still selected. Choose a profile above to try again.` (not naming a profile, so it stays correct after renames or duplicate names).

Partial failure (clear): headline `Cleared <S> of <T> workspaces. <F> failed.` Same lists and footer.
Total failure (S = 0): `Could not assign any of the <T> workspaces to <P>.` / `Could not clear the profile of any of the <T> workspaces.` Same failed list and footer.

Failure reasons (`<reason>`), always derived from the **observed** final labels (5.2), never from which write call rejected:
- `<error message>` of the failed call if non-empty, else `unknown error`, only when observation shows the workspace is back to its previous profile labels. The reason is then prefixed `no change: `.
- `change undone` when the add worked, a later step failed, and verification shows the previous profile labels restored.
- `now has <names>; press again to fix` when verification shows a set that is neither the target nor the previous one (two labels, or a different one). Shown in `statusDanger` with a leading `!`. Names are profile names (or ids for removed profiles).
- `could not confirm the result; check this workspace and try again` when the workspace could not be re-read (offline). Never worded as undone.
- `another device changed this workspace; press again` when verification shows labels beyond the target and the previous set.
- `workspace no longer exists` when `refresh()` yields null or the live lookup finds nothing.
- `profile was removed` when the target profile no longer exists at that workspace's turn (5.4).

The headline is a polite live region on Android, and is also announced explicitly on iOS and web (6).

### 3.5 Current profile text in select mode

Computed with `profileOfKnown(labels, knownIds)` as the single-row view does: `Home`, `Work`, `No profile`. A workspace carrying a label of a removed profile reads `No profile`. A workspace carrying two known labels reads the first known plus ` (2 labels)`.

### 3.6 Empty and degenerate states

- No workspaces on the chosen host: `No workspaces yet.`; the Select button is hidden.
- No profiles defined: profile chips absent, `Clear profile` stays. Helper text `Add a profile above to assign workspaces to it.`

## 4. Data model and settings

No new settings document and no change to an existing one.

- Source of truth stays the `profile:<id>` label on each workspace, written with `paseo.workspaces.ref(ref).setLabel(label, { assigned })` (returns `{ labels }`) and verified with `refresh()` on the same handle (returns the workspace or null when gone). Label scope is the workspace, on the host.
- `profilesSettings` (scope: **host**) is read only for the profile list and names. Profile ids and labels are host-specific: two hosts can each have a `work` profile with different environments. Therefore every query, selection key, run, lock and undo record is scoped to one host id (`ref.hostId`); the picker lists only `useWorkspaces` results whose `ref.hostId` equals the host whose `profilesSettings` the screen is showing, and a target profile id is only ever applied to workspaces of that host. Host switching clears the selection.
- `activeSettings`, `recentSettings`, `workspaceHistorySettings` (scope: device) untouched. Select mode, selection, run progress, result and undo record are **per device, in memory** (selection and result per screen visit; run registry and undo record per app session). Nothing is saved.
- Profile ids and labels reuse `profileLabel`, `profileOf`, `profileOfKnown`, `profileLabelsOf`, `assignmentPlan` from `shared/profiles.ts`. No new id or label rule. Profile names appear as typed; ids appear only to disambiguate duplicate names or removed profiles.

### 4.1 Code structure

- `client/bulk-assign.ts` (new; no React, types only from the SDK): pure orchestration.
  - Selection maths: `toggleKey`, `selectProject`, `pruneSelection(selected, listedKeys)`.
  - `type Item = { key, ref, title, projectKey, projectTitle }`. Items are built from **one flat host-filtered `useWorkspaces({ where: host match and not background })` snapshot**, not from label groups, so unlabeled workspaces, titles and project context are all present. The label-group query remains only for the existing id-reuse check.
  - `runBulkAssign({ hostId, items, target, io, concurrency, onProgress })`. `target` is `{ kind: "assign", id } | { kind: "clear" }`. `io` is the seam: `readLabels(item) => Promise<string[] | null>` (live: `handle.refresh()`; `null` = gone), `write(item, add|remove label) => Promise<void>` (the `setLabel` call), `profileExists(id) => boolean` (reads the **latest** profile list through a ref, not a closure captured at press time), `lock(key, fn)` (the shared per-workspace lock, 5.4). Returns `BulkOutcome[]` = `{ key, title, projectTitle, status: "assigned" | "unchanged" | "failed", reason?, before: string[], after: string[] | null }`, where `before` and `after` are profile-label sets used by Undo and by the messages.
  - `summarizeBulk(outcomes, target, profileName, expanded)` returns `{ headline, succeeded, failed, footer }` with the exact copy of 3.4.
  - `undoPlan(outcomes)` builds the restore items.
  - `currentProfileText(labels, knownIds)`.
- `client/assign-lock.ts` (new, no React): module-level registry keyed by `hostId`: per-workspace-key promise chain (`lock`), the set of active runs `{ targetProfileId | clear, total, done }` with `subscribe/getSnapshot` for `useSyncExternalStore`, and `isProfileBusy(hostId, id)`.
- `client/assign.ts`: `assignProfile` keeps its signature and callers, and is run under the same lock. The sidebar's assign (`client/sidebar-view.tsx`) calls through `lock(hostId + key, ...)` so a sidebar assign and a bulk write to one workspace never interleave. Rollback now lives in the runner (5.2); `assignProfile` itself stays the add-then-remove primitive.
- `client/manage.tsx`: select mode UI, host chooser, confirm row, calls the runner. Remove flow gets the busy check (5.4).
- `shared/profiles.ts`: unchanged.

## 5. Edge cases and failure handling

### 5.1 Labels are read live, per workspace, just before its turn

Press-time labels are used only for the confirm text and the `before` display. The **plan for each workspace is computed from `io.readLabels` immediately before its first write** (inside the lock), via `assignmentPlan(liveLabels, next)`. Consequences: another device that removed `Work` first no longer causes a skipped add (the live read shows `Work` absent, so it is added); an `unchanged` result is judged on live labels. The remaining window (between that read and the write) is covered by verification (5.2). `assignmentPlan` removes every `profile:*` label seen, so removed-profile labels and stray duplicates are cleaned in the same pass. The first live read also becomes `before` for the outcome and for Undo.

### 5.2 Observe, then act: no claim without verification (central rule)

A rejected `setLabel` does not tell us whether the host applied it (connection lost after the host acted but before the ack). So **no outcome and no compensation is based on which call rejected**. Per workspace, inside the lock:

1. `before` := live profile labels (5.1). Compute plan. If `plan.add` is null and `plan.remove` is empty, outcome `unchanged`.
2. Write: add first, then removals in plan order. For assign, stop at the first rejected write; for clear, keep attempting the remaining removals (purely subtractive, any progress helps).
3. If every write resolved, run **verify**: `after := readLabels`. If `after` profile labels equal exactly the target (or empty for clear), outcome `assigned`. If `readLabels` returns null, `workspace no longer exists`. Otherwise (a concurrent writer added or removed something) treat it as a failure to repair, step 4.
4. On any rejection or verify mismatch: **settle**. Call `readLabels` (a real `refresh()`, with one retry after 500 ms). If it cannot be read, outcome failed `could not confirm the result` (and no compensation is attempted, nothing is called undone). Otherwise let `observed` be the live profile labels and choose the repair goal:
   - `observed` equals the target only (or empty for clear): the host did apply it. Outcome `assigned`, ignoring the rejection.
   - Otherwise the goal is to restore `before`: add back every label of `before` missing from `observed`, **then** remove every label in `observed` that is neither in `before` (this removes the target we added, and anything else we did not see). Adds first means the workspace never goes to zero profile labels while restoring.
   - Re-observe. If `observed2` equals `before`: outcome failed, reason `no change: <error>` (or `change undone` if the target had been added). If equal to the target: `assigned`. If neither: outcome failed `now has <names>; press again to fix`. If labels exist beyond `before` and the target that we did not write: `another device changed this workspace; press again`.
5. Every status reported (`assigned`, `unchanged`, `failed` and its reason) is therefore a statement about `after`, the last observed profile-label set, and that set is stored on the outcome.

The invariant, restated precisely: after a run the workspace's observed profile labels are exactly the target, exactly `before`, or the outcome is failed with the named repair reason and the workspace stays selected. A retry (`assignmentPlan` on live labels) is idempotent and repairs any of these.

Worked examples (each is a test):
- `[Home, Work]`, assign Travel, remove Home OK, remove Work rejected: settle observes `{Home removed, Work, Travel}` = `[Work, Travel]`; repair adds Home back (before had it), removes Travel: observed `[Home, Work]` = before, reason `change undone`. Home is not lost.
- `[Home]`, assign Work, add applied but ack lost, remove Home applied but ack lost: observed `[Work]` = target, so `assigned`, not `undone`, and no rollback runs.
- `[Home, Work]`, assign Home: plan adds nothing, removes Work. If the removal rejects, observed still `[Home, Work]` = before: failed `no change`, nothing is two-labelled worse than before.
- Another device removes Work between press and run for `[Home, Work]` assigned Work: live read shows `[Home]`, plan adds Work and removes Home; outcome checked against observed labels.

### 5.3 Partial failure and retry

- Outcomes are per workspace. The run never aborts early; every selected workspace is attempted (subject to 5.4 revalidation).
- After the run: selection := exactly the failed keys. Succeeded and unchanged keys are deselected.
- The result card persists until the next run replaces it. Retry uses any chip against the failed set; the user may also change the selection first. Each run reads live labels, so a half-applied earlier attempt is repaired by idempotence.
- No effect watches snapshots to infer success or failure. Verification (5.2) is the only source, which also removes any dependence on the order in which a snapshot update and a call resolution arrive.

### 5.4 Concurrency, coordination, revalidation, limits

- **Across workspaces**: bounded concurrency of 4, one constant, easy to lower to 1.
- **Per workspace and across entry points**: every write sequence (bulk, sidebar single assign, Undo) holds `lock(hostId, key)` from `assign-lock.ts`, a module-level promise chain, so two sequences for one workspace are strictly ordered even when started from different screens or after a remount. The second sequence reads live labels only after the first finishes, so the "start Home, reopen Profiles, assign Work" scenario ends consistent: the last-run sequence wins and sees the first's result.
- **Per-host run registry**: the screen subscribes with `useSyncExternalStore`. While any bulk run is active on the host, chips are disabled on every screen instance (a remounted screen included) and the sidebar's single assign is queued behind the per-workspace lock rather than refused.
- **Revalidation at each workspace's turn**, inside the lock: `profileExists(targetId)` against the latest profile list, and `readLabels` non-null. If the target profile was removed while the workspace was queued, the workspace is not written and fails `profile was removed`, so a later write can never recreate an orphan label for a deleted profile. The Remove-profile button for profile `<id>` is disabled while `isProfileBusy(hostId, id)` with the line `Assignment to <name> in progress.`, closing the remaining window from the other side. A rename on another device is harmless: labels use the id.
- A second run cannot start while one is active on the host (button disabled, and the runner guard returns immediately).
- Leaving the screen or pressing `Done` during a run does not cancel it; the registry keeps it visible (3.1). The result is shown if the screen is mounted again, held in the host's session state until read or replaced.
- Selection survives live list changes: selection is intersected with currently listed keys on each render (no effect).
- No selection cap. At 200 workspaces and concurrency 4 a run is roughly 200 to 800 calls (write plus verify reads); acceptable.

### 5.5 What happens to the sidebar

Nothing new. Writes update workspace snapshots as today, so the sidebar updates live. A project mid-run can appear under Multiple profiles for a moment.

## 6. Accessibility and phone layout

- **Pinned bar, bounded.** Phone (`layout.compact`) and wider: the bar is rendered once, pinned to the bottom of the screen container outside the main ScrollView. Its height is bounded: row 1 is the summary plus `Clear selection`; row 2 is the chips in a single-line **horizontal ScrollView** (not wrapping), so twenty profiles or large text cannot grow the bar. Chip text uses `numberOfLines={1}` with a max width of about 160, while the accessibility label carries the full name. The confirm row replaces row 2 in place (same height class, the question wraps and is the only variable part, capped at 3 lines then scrolls). In landscape the bar stays one height; the main content gets matching bottom padding measured from the bar's `onLayout`, not a constant, so large text and landscape never hide rows.
- **Results are not pinned.** The result card, the Succeeded list and the Failed list live in the main scroll; the lists use a max height of 240 with their own scroll, and the failed list collapses to 5 with `Show all <F>`. A failed list of 100 entries therefore cannot take over the viewport.
- **Keyboard.** The bar is hidden while a text input on the screen has focus (select mode and typing a new profile name do not overlap, and the bar must not float over the keyboard); it reappears when the input blurs.
- **Touch targets**: minimum 44 by 44 for rows, project toggles, chips, `Cancel`, `Clear`, `Undo`, `Show all`. Existing single-row chips are not changed.
- **Roles**: row is `accessibilityRole="checkbox"` with `accessibilityState={{ checked, disabled }}` and label `<title>, <current profile text>`. Project toggles, chips and card buttons are `button`.
- **Announcements, per platform.** `accessibilityLiveRegion="polite"` works on Android only (RN 0.81), so it is not relied on. The plugin's UI imports do not expose `AccessibilityInfo`, so the first implementation step is to probe what the SDK exports; the design is: (1) selection count changes are exposed through the summary's `accessibilityLabel` and `accessibilityLiveRegion` on Android; on iOS the same count is part of the focused chip's label (`Assign 3 workspaces to Work`), which is read when focus lands on a chip; (2) run completion and result headline are announced through `AccessibilityInfo.announceForAccessibility` where the SDK allows it (react-native `AccessibilityInfo`, imported from the same module the screen already imports its primitives from), otherwise through a toast (`useToast`, which hosts announce) with the headline text, and the headline is also a live region on Android and `role="alert"` on web. Progress is announced only at start, at completion and at 50% for runs over 20, not per workspace, to avoid chatter.
- **Focus recovery.** Pressing a chip disables it. Before disabling, focus is moved to the summary element (a focusable container with the live label) so the focus does not fall to the page root, and after the run completes focus returns to the first remaining chip. When the confirm row opens, focus goes to `Cancel`; on dismiss or completion it returns to the `Clear profile` chip. When a profile chip disappears (profile removed), focus moves to the summary.
- **Not colour-only**: `☑` glyph plus accent background; failure rows use `!`; the danger `Clear` confirm button also carries text.
- **Text size**: result text wraps; only row titles keep `numberOfLines={1}`.
- Only SDK/React Native primitives already used in `manage.tsx`. Comment hygiene: no comment in `client/` may contain the audited words (the CI audit is a plain grep, comments included).

## 7. Out of scope

- Bulk archive, pin, move between projects and other bulk actions.
- Select by search or filter, shift-click ranges, drag-to-select, keyboard shortcuts.
- Bulk assign from the sidebar view or context menus. (The sidebar's single assign gains the shared lock only.)
- Persisting selection, select mode or the undo record, or syncing them between devices. Reason: a half-made selection is meaningless after the list changes, and a durable undo would need a schema bump and cross-device conflict rules.
- Changing the single-row chips, the assignment model, the label format, the `PROFILE_METADATA_KEY` flow, or how `projectSections` resolves mixed projects.
- Batching label edits into one host call: the SDK offers only per-label `setLabel`. The runner's `io.write` seam lets a batch API replace it later.
- Server-side changes and manifest or version changes. CHANGELOG gets one line under `## [Unreleased]` only.
- Cancelling a running apply (deferred: cancel would leave the same partial state; the registry makes the run visible instead).
- Deferred, with reason: a dedicated audit-grade VoiceOver/TalkBack automated test. The repo has no native UI test harness, so those checks are a documented manual checklist (section 9) and not CI.

## 8. Alternatives considered and rejected

1. **Always-on checkboxes (no select mode).** Rejected: doubles the visual weight of every row for the common one-off assign.
2. **Long press to enter selection.** Rejected as the only entry: long press already opens a context menu in the sidebar and is undiscoverable on desktop. Could be added later.
3. **Per-row dropdown plus "apply to selected".** Rejected: more steps, needs a new picker.
4. **Confirm dialog before every apply.** Rejected for *assign* (recoverable via Undo, one extra tap on every run). Accepted for *Clear profile*, where memberships are not reconstructible by hand; see 3.3. (Revised after review.)
5. **Fully parallel or fully sequential writes.** Rejected, see 5.4.
6. **Remove first, then add.** Rejected: a failure after the remove leaves the workspace in no profile. Add-first plus observe-and-restore keeps "a failure keeps you in a profile".
7. **Leave failed items unselected and only list them.** Rejected: retry would mean re-selecting by hand.
8. **A new `bulk` settings document.** Rejected: nothing to persist.
9. **Roll back all succeeded workspaces when any fails.** Rejected: no transaction primitive; per-workspace reporting is the goal. (Undo is explicit and user-triggered, not automatic.)
10. **An effect that watches workspace snapshots for duplicate labels after a run.** Rejected: snapshot arrival order versus call resolution is not guaranteed, so an effect can misread an intermediate state as another device's change. Direct verification with `refresh()` replaces it.

## 9. Test plan

All in vitest under `tests/`. Pure logic lives in `client/bulk-assign.ts` and `client/assign-lock.ts`, tested with a fake host (`FakeHost`): an in-memory label store per workspace, `io.readLabels`, `io.write`, and fault injection in **both** modes: `reject-before` (call fails, nothing applied) and `reject-after` (mutation applied, then the call rejects, i.e. lost ack), at any call index, plus `unreadable` (refresh fails) and `externalWrite(atCall, fn)` to model another device. No React rendering needed. File: `tests/bulk-assign.test.ts`.

Selection
1. Toggle adds then removes a key; selection is a set.
2. Select-all-in-project selects exactly that project's keys; other projects (and the same project key on another host) untouched.
3. Select-all on a fully selected project becomes Clear and deselects only that project.
4. Selection pruned to listed keys when a workspace disappears.

Runner, success paths
5. N workspaces: each processed exactly once with a live read, correct target.
6. A workspace already in the target state (live) is `unchanged`, no `setLabel` call.
7. Clear removes all `profile:*` labels including removed profiles', touches no other labels.
8. Idempotence: the same assign twice is a no-op the second time, including from a half-applied state.
9. Final state agrees with outcome: after every run, outcome `assigned` implies observed labels equal the target; `failed` implies the reason matches the observed set (property test, below).

Failure injection (both fault modes, every call index)
10. Property test: random starting label sets, random target, one fault (either mode) at every call index. For every case the observed final profile labels equal exactly the target, or exactly `before`, or the outcome is failed with a repair reason that names the observed set. Never "undone" unless observed equals before.
11. `reject-before` on the add: labels unchanged, `no change: <error>`.
12. `reject-after` on the add (applied, ack lost) then removal succeeds: outcome `assigned`.
13. `reject-after` on the only removal for `[Home]`→Work (both applied, acks lost): `assigned`, no rollback call made.
14. `[Home, Work]` assign Travel, Home removal OK, Work removal rejected: final `[Home, Work]`, reason `change undone`, Home not lost (finding case).
15. `[Home, Work]` assign Home, Work removal rejected: final `[Home, Work]`, `no change`.
16. Rollback itself rejected (both modes): reason `now has <names>; press again to fix`; a retry ends with exactly the target.
17. `unreadable` after a failure: reason `could not confirm the result`, no compensation call made, never says undone.
18. Clear with one of several removals failing continues the others and reports failed with the observed remainder.
19. One failure among many: others complete; outcomes in input order, exact S/F counts. Every workspace failing yields the S = 0 headline.
20. `refresh` returns null: `workspace no longer exists`.

Concurrent writers and ordering
21. `externalWrite` removes the target between press and turn: live read causes an add; final labels verified equal target.
22. `externalWrite` adds an unrelated profile label after our write: verify mismatch, repaired or reported `another device changed this workspace`. Ordered-transition test: snapshots delivered before, after, and between call resolutions produce the same outcome (the runner never reads snapshots).
23. Two runs from two "screen instances" targeting overlapping workspaces (Home then Work): every workspace ends with one profile, the later sequence's, no orphans; the lock serializes per key (assert no interleaving of calls for one key).
24. A sidebar-style single `assignProfile` under `lock` during a bulk run on the same workspace is queued, not interleaved.

Revalidation and host scope
25. Target profile removed while the run is queued (`profileExists` flips after k items): remaining items fail `profile was removed`, **zero** label writes for them, no orphan label. The already-written ones are reported as before.
26. `isProfileBusy` true during a run, false after; Remove button disabled test covers the pure predicate.
27. Host scope: two hosts, both with a `work` profile and workspaces `a`, `b`; running against host 1 touches only host-1 keys even if keys collide in name; host switch clears selection; locks and run registry do not collide across hosts.

Concurrency and progress
28. Concurrency 4 gated fake: never more than 4 in flight; per workspace add precedes removals.
29. `onProgress` once per finished workspace, monotonic, ends at total; registry exposes `done/total` and clears at the end.
30. A second run on the same host while one is active is refused.

Undo
31. Undo after assign restores exact previous profile labels (including a removed profile's label and two labels); after clear likewise.
32. Undo skips a workspace whose labels changed since (`changed since; left as is`) and writes nothing to it.
33. Undo's own failure modes pass the same property test (10); Undo is itself undoable once.

Messages
34. `summarizeBulk` produces the exact strings of 3.4: all assigned (singular, plural), all cleared, partial assign/clear, total failure, unchanged count line, footer text without a profile name.
35. Succeeded list collapses to 10 plus `and <m> more`; failed list shows 5 with `Show all`, expanded shows all.
36. Identity text: two projects each with workspace `main` read `<project> / main`; identical project and title get ordinals; duplicate profile names get ` (<id>)`; a profile renamed after press does not change an existing result.
37. Reason fallbacks: empty message gives `unknown error`.

Existing behaviour and rules
38. `tests/profiles.test.ts` `assignmentPlan` cases stay green; add a case with a stale removed-profile label present.
39. Source audit test (plain fs read of `client/bulk-assign.ts`, `client/assign-lock.ts`, `client/manage.tsx`) for the audited tokens, same regex as CI.
40. `currentProfileText`: `Home`, `No profile` for orphan labels, `Home (2 labels)`.

Manual checklist (documented in the PR; no native harness exists): phone-width and landscape, 20 profiles with long names, system large text, on-screen keyboard open then closed; select a project of 6, assign, kill the network mid-run, confirm the card lists failures and only they stay selected; clear confirm focus lands on Cancel; VoiceOver (iOS): summary count, chip label with count, result headline announced, focus after run; TalkBack (Android): same plus live region; web keyboard: Tab order reaches rows, chips, confirm, Undo, and Enter/Space toggle a row.

## 10. Rollout

- CHANGELOG, under `## [Unreleased]` only: `Profiles: select several workspaces on the Profiles screen and assign them to one profile, or clear their profile (with confirmation), in one action. Every change is checked against the host afterwards, failed workspaces stay selected so you can retry, and Undo restores the previous profiles. Assigning a workspace from the sidebar no longer interleaves with an assignment in progress.`
- README and OVERVIEW: one sentence each in the Setup section describing Select mode and Undo.
- No version change, no manifest change, requires Paseo 0.17.4.
- New state, scope summary: select mode, selection, host choice: per device, in memory. Run registry and undo record: per device, per app session, in memory. Nothing per host is stored, and no settings document changes.

## 11. Open questions (not resolvable from the repo)

1. `setLabel` on a missing workspace: reject or silent resolve? Either way `refresh()` returning null is the source of truth for `workspace no longer exists`; probe the actual behaviour on a live 0.17.4 host.
2. Does `PaseoWorkspace` returned by `refresh()` expose `labels`? The plugin contract type does (`labels: readonly string[]`); the runner's `readLabels` must confirm that on the client handle (otherwise read it from the workspace snapshot after `refresh()` resolves). Probe before building.
3. Does `refresh()` hit the host or return a cache? Verification needs a real read; if cached, wait for the next snapshot containing the written label with a 3 s timeout and report `could not confirm` on timeout.
4. Is concurrency 4 safe on the daemon (rate limits)? One constant.
5. Which host does `ManageScreen`'s `useSettings(profilesSettings)` read when several hosts are connected? Section 3.1 assumes a host chooser backed by `useHosts()`; if the screen already receives a single host, the chooser is omitted and `hostId` comes from there. Resolve before building; the scoping rules in 4 hold either way.
6. Does the plugin UI export expose `AccessibilityInfo` (or an announce helper)? If not, completion is announced via `useToast`, as in section 6.
7. Does the screen container allow an absolutely positioned pinned bar on every host (native and web)? If not, fall back to the bar above the list, still bounded in height.

## 12. Review log

Reviewer findings and decisions. All 12 were checked against the code (`client/assign.ts`, `client/manage.tsx`, `client/sidebar-view.tsx`, `shared/profiles.ts`, and the SDK typings `PaseoWorkspaceHandle`, `WorkspaceRef`, `useHosts`). None was rejected.

1. critical, uncertain writes before compensating (5.2, 11): **Accepted.** `PaseoWorkspaceHandle.refresh()` exists, so 5.2 is rewritten as observe-then-act: outcomes and compensation come from re-read labels, never from which call rejected. Tests 11 to 17 inject faults after the mutation (`reject-after`).
2. critical, Clear is irreversible and unconfirmed: **Accepted.** Clear gets an inline confirm (focus on Cancel); every changing run offers Undo restoring exact previous labels with newer-change protection (3.3). Alternative 4 is revised; the old "undo is out of scope" line is removed.
3. high, host scope: **Accepted.** `profilesSettings` is host-scoped and `WorkspaceRef` carries `hostId`; all queries, selection, runs, locks and undo are keyed by host id; host chooser added (3.1, 4, open question 5). Test 27.
4. high, `[Home, Work]` assign Travel rollback: **Accepted.** Rollback now restores the full `before` set (adds first), and "undone" requires observed equality. Tests 14 and 15 replace the old 9 and 11.
5. high, stale plan when another device removed Work: **Accepted.** The plan is computed from live labels at each workspace's turn (5.1); test 21 asserts the final state.
6. high, queued writes recreating orphans after Remove: **Accepted.** Revalidation at each turn (`profile was removed`, zero writes) plus a Remove button disabled while the profile is busy (5.4). Tests 25 and 26.
7. high, multiple entry points and remount overlap: **Accepted.** `client/assign-lock.ts` provides a per-host per-workspace lock used by bulk, sidebar single assign and Undo, and a run registry that survives unmount. Tests 23, 24, 30. Section 7 narrows to "sidebar gains the lock only".
8. high, runner inputs (refs, titles, unlabeled workspaces, live lookup): **Accepted.** Items come from one flat host-filtered `useWorkspaces` snapshot; the runner receives `io` seams (`readLabels`, `write`, `profileExists`, `lock`) (4.1).
9. medium, late snapshot misread as another device: **Accepted.** The snapshot-watching effect is deleted (alternative 10); verification replaces it. Test 22 covers ordered transitions.
10. medium, ambiguous titles and names: **Accepted.** Entries read `<project> / <title>` with ordinals if still equal, duplicate profile names get ` (<id>)`, the profile name is captured at press time, and the footer no longer names a profile (3.4). Test 36.
11. medium, unbounded layout: **Accepted.** Bar bounded (single-line horizontal chips, truncated names), results in the scroll with 240 max height and 5-entry collapse, keyboard rule, onLayout-measured padding (6). Landscape, keyboard and large text are in the manual checklist because no native test harness exists (deferred automation, section 7).
12. medium, accessibility on iOS, focus, targets: **Accepted.** Platform announcement strategy, explicit focus recovery, disabled-row hint, minimum 44 targets, and a VoiceOver/TalkBack/keyboard manual checklist (6, 9). Whether `AccessibilityInfo` is exported by the plugin UI is open question 6 with a toast fallback.

## Review round 2 decisions

- Bulk assign acts on the screen's own host (`host.id`), the host whose profile settings the screen shows; the host chooser is removed.
- Rollback only removes labels this run added and stops at the first failed restoring add; labels added by other devices are never touched.
- Undo is offered for any workspace whose profile labels a run changed, including failed ones. Done is disabled during a run and asks `Discard undo for the last change?` when an Undo record exists.
- Profile deletions are seen through a per-device, in-memory list the Profiles screen publishes. Only a mounted screen can read the settings, so once the screen is gone the remaining workspaces of an assignment fail with `could not check the profile list; open Profiles and try again` and are not written (accepted limit: a run cannot finish unattended).
- `assignProfileQueued` stops without writing when the live read fails or the workspace is gone.
- Failed workspaces to retry are stored with the result record, so any instance of the screen selects them.

## Review round 3 decisions

All 11 findings were checked against the code and were real; none was rejected. Each fix with a pure-logic test was confirmed to fail when the fix is reverted in a scratch copy.

- Remove queried labels on all hosts: **Fixed.** `carriersOf` and `labelsOnHost` count only the screen's host (the id reservation and the cleanup). Test: "profile ids and carriers come from the screen's host only".
- Undo reversed another device's deletion: **Fixed.** A final set that lacks a label the run did not try to remove is `noUndo`, like a foreign addition. Test: the rollback test now asserts the undo plan is empty.
- Undo attached a workspace to a profile created again under an orphaned id: **Fixed.** The registry records when an id appears as well as when it disappears (`profileChangedSince`); a restoring add of an id that changed since the run fails with `profile was removed or created again`.
- Remove and assignment not coordinated: **Fixed.** `beginRemoval` makes `profileStatus` answer "removed" from the press of Remove until the cleanup ends, so no new carrier can appear; the carrier list is read after the save from the latest render, and each label is removed by `removeLabelQueued` under the workspace lock after a live read. Accepted limit: a single-workspace write already past its status check when Remove is pressed, on a workspace that did not yet show the label, can still leave an orphan label (harmless, hidden, and Add skips ids still in use).
- Closing a screen resurrected a deleted profile: **Fixed.** The newest published list answers while any screen is mounted, so closing the screen that saw a deletion cannot fall back to an older screen's list. The per-owner lists are gone, only the set of mounted owners remains.
- Undo bypassed the mounted-screen requirement: **Fixed.** A restoring add needs a readable profile list (`unknown` fails with the unknown-list message); labels of profiles already gone before the run are still restored as they were.
- Pruning and confirmation derived only at render: **Fixed.** The selection and the Clear confirmation are one `PickState`; every change of the selection closes the confirmation, and an effect prunes the stored selection (skipped while the list is empty, which is a list still loading, so a retry selection survives a remount). `confirmIsActive` and `selectionSignature` are deleted.
- Discard confirmation unscoped: **Fixed.** It is tied to the undo record that was current when it opened (`discardIsActive`).
- Label order lost: **Fixed.** Label groups are keyed by workspace, position and label (`labelGroupKeys`, `labelsByWorkspace`), so each workspace's order is kept.
- Focus on profile removal: **Fixed.** An effect moves focus to the summary when a profile disappears from the list in select mode (not while running or confirming). The effect itself has no automated test (no render harness); `profileDisappeared` is tested.
- 44pt targets and width: **Fixed in styles, manual check only.** Chips get `minWidth: 44`, the summary row wraps and the summary may shrink. No automated test exists for layout; added to the manual checklist (narrow phone, large text).
- Wiring tests were pure helpers: **Partly accepted.** The result-to-selection sync, confirmation invalidation and pruning now live in pure functions (`adoptResult`, `pickKeys`, `prunePick`, `openClearConfirm`) with tests across successive changes. That the hook calls them still needs a render harness, which the project does not have.

## Review round 4 decisions

All 8 findings (and the Low test finding) were checked against the code and were real. Fixes with pure-logic tests were confirmed to fail when the fix is reverted in a scratch copy.

- Rollback changed the effective profile ([Home, Work] assign Travel): **Fixed.** A restored label lands last, so when that would reorder the surviving labels the rollback writes nothing and the result is reported as it stands ("now has ..."). "Change undone" now needs the same label sequence, not just the same set. The older test that expected the reordered result was replaced.
- Undo recreated a label during Remove: **Fixed.** A restoring add is refused while the profile is being removed (`profileRemoving`), and `isProfileBusy` also covers an Undo run whose entries carry the profile's label, so Remove waits for it. Accepted limit, as in round 3: a write already past its check when Remove starts, on a workspace that did not yet show the label, can leave a harmless hidden orphan label.
- Starting a run republished a stale list: **Fixed by deleting the line.** The screen's effect already publishes every list change, and `execute` no longer overwrites a newer registry entry. No automated test (the hook has no render harness).
- Successful settlement hid another device's deletion: **Fixed.** A success whose final labels lack a label this run never tried to remove is marked `noUndo`, so Undo does not put it back.
- Assignment to a profile deleted and created again under the same id: **Fixed.** The press records the profile epoch and an assignment checks `profileChangedSince` like a restore does (`profile was removed or created again`).
- Selection pruning skipped a genuinely empty host: **Fixed.** The empty-list exception now applies only until a list has arrived on this screen (`prunePick(..., loading)`).
- Focus recovery depended on render order: **Fixed.** The run's end and the result/undo records are published in one update (`settle` option, `end(patch)`), so no render sees the run over and the result missing, and the focus effect sees the final selection. Test counts the published states.
- Pinned bar hidden after Cancel with a focused input: **Fixed.** Closing the editor (Cancel, Save, profile gone) clears the typing flag itself instead of relying on a blur. No automated test (no render harness).
- Low, test did not run a failed restoring add: **Fixed.** The test now fails the restoring add of Home and asserts that Work is not removed afterwards.

## Review round 5 decisions

All 7 findings (and the Low test finding) were checked against the code and were real, except that the Clear half of one finding is an accepted limit. Fixes with pure-logic tests were confirmed to fail when the fix is reverted in a scratch copy.

- Undo put labels back in another order (`[Home, Work]`, assign Work, Undo gave `[Work, Home]`): **Fixed.** A restore now compares label sequences, not sets, and plans from the first mismatch: labels past it are removed (first) and put back in order. The test that accepted the wrong order is tightened to the exact sequence.
- Rollback bypassed the profile checks: **Fixed.** The rollback's restoring adds use the same check as Undo (profile being removed, changed since the press, list unreadable); when one fails nothing is written and the result is reported as it stands.
- A failed restore made another device's label undoable: **Fixed.** A label counts as this run's only if the run tried to add it, not merely because it is in the wanted set.
- Queued single assignment lacked the epoch check: **Fixed.** `assignProfileQueued` takes the profile epoch at the call (the press) and refuses a profile that was removed or created again while it waited.
- Removal-only Undo bypassed the mounted-screen requirement: **Fixed.** A restore needs a readable profile list for every label it adds or removes. Clear is **an accepted limit**: it adds nothing and needs no profile list, the user confirmed it explicitly, and stopping halfway would leave workspaces partly cleared.
- Pruning raced with a failure result: **Fixed.** `adoptResult` drops keys that are not listed (keeping the loading exception), so a vanished workspace is not selected when it returns. No render test; the pure function is tested.
- Editor unmounted by another device's deletion left the typing flag set: **Fixed.** An effect closes the editor and clears the flag when the edited profile is gone. No render test (no harness).
- Low, settlement retry not covered: **Fixed.** A test makes the first settle read fail and the second succeed; it fails if the retry is removed.

## Review round 6 decisions

All 7 findings (and the Low test finding) were checked against the code and were real; none was rejected. Runner fixes with pure-logic tests were confirmed to fail when the fix is reverted in a scratch copy. The screen effects have no render harness; their pure parts are tested.

- Undo compared label sets, so a reordering by another device passed revalidation: **Fixed.** The `expected` check compares sequences (`sameSeq`).
- Settlement made a foreign addition undoable: **Fixed.** A success is `noUndo` when the final labels hold a label this run did not try to add, as well as when one it did not try to remove is gone (`changedElsewhere`).
- Restoring `[Home, Work]` from `[Work]` could leave no profile: **Fixed.** The adds that come before the first label that must be removed and added again go first, then the removals, then the rest of the adds. Home is added before Work is removed.
- Restore validated additions only up front: **Fixed.** A restoring add is checked again (`addBlock`) immediately before it is written; a blocked add stops the run for that workspace and settlement reports it.
- Remount reselected failures the user had cleared: **Fixed.** Any change of the selection records the current result in `dismissedResults` (assign-lock.ts); `adoptResult` skips a dismissed result.
- Result card said failed workspaces are still selected after Clear selection: **Fixed.** The heading (`failedHeading`) and the retry footer follow whether a failed workspace is still selected.
- Focus did not return to Clear profile after a confirmed Clear: **Fixed.** `focusAfterRun` takes `cleared`; the confirmation effect no longer tries to focus the chip while the run is starting.
- Low, overlapping-run test only checked the first write: **Fixed.** It asserts the full per-workspace call sequence.
