# Bulk assign

Status: implemented, simplified (Undo and rollback cut, see 8). Applies to the Profiles screen (`client/manage.tsx`, section "Assign workspaces").

## 1. Problem

The Profiles screen assigns a workspace to a profile one row at a time: each row has one chip per profile plus None. Moving a whole project (or twenty workspaces after adding a profile) is twenty-plus taps, and on a phone each tap is a separate small target in a long list. There is also no way to see the result of a batch, because there is no batch.

Goal: pick several workspaces, choose one profile (or None), apply once, and learn exactly what happened, including when some updates fail.

## 2. Recommendation in one paragraph

Add an explicit **Select** mode to the "Assign workspaces" card, scoped to the screen's host. In select mode each row gets a checkbox, each project header a "select all in this project" toggle, and a compact pinned action bar offers one chip per profile plus "Clear profile". Applying runs a pure, unit-tested runner (`client/bulk-assign.ts`) that, per workspace, reads the **live** labels, writes the new label first and then removes the others, and then **verifies the result by re-reading the workspace** (`refresh()`), never by trusting the outcome of a write call. Writes are serialized per workspace through a per-host lock shared with the sidebar, with bounded concurrency across workspaces. The result is a per-workspace outcome list derived from the observed final labels. Succeeded workspaces leave the selection, failed ones stay selected and are listed, so the same action retries them. `Clear profile` asks for confirmation.

There is no Undo and nothing is rolled back (see 8). Selection and run state are screen/session state on this device. Nothing new is persisted to settings.

## 3. User-visible behaviour

### 3.1 Entering and leaving select mode

- Heading row of "Assign workspaces" gains a text button at the right: `Select`; in select mode `Done`.
- `Done` clears the selection and the last result and returns rows to the normal per-row chips. It is disabled while a run is active. Default is not select mode, so existing behaviour is unchanged.
- In select mode the per-row chips are hidden. Each row shows its current profile as plain text (see 3.5).
- Leaving the screen discards select mode and selection. A **running** apply is not cancelled and is not forgotten: it is tracked in the per-host run registry (5.4), and reopening the screen shows `An assignment is still running (<done> of <total>).` with all chips disabled until it finishes.
- Host scoping (see 4): the card lists and acts on the screen's host only (`host.id` of the screen props).

### 3.2 Selecting

- Each workspace row is one pressable target spanning the full row width, minimum height 44, with a checkbox glyph (`☐` / `☑`), the workspace title, and the current profile. Pressing the row toggles it.
- Each project header gets a pressable beside the title: `Select all` when not every workspace in the project is selected, `Clear` when all are. Accessibility labels: `Select all workspaces in <project title>` / `Clear selection in <project title>`.
- Select-all acts on the workspaces listed under that project (non-background, same host). It never touches other projects.
- Summary text, always visible in select mode: `<n> selected`.
- A `Clear selection` text button in the bar, shown only when n > 0 (this clears the selection set only, not any profile).
- A row pressed while an apply is running is ignored, and it is exposed as `accessibilityState.disabled` with the hint `Unavailable while an assignment is running`.
- The selection always shows only workspaces that are listed now, and the stored selection is pruned for good when a workspace stops being listed: a workspace that disappears and comes back is not selected again.

### 3.3 Applying and confirming

The pinned bar (6) contains one chip per profile in profile order (label: `Assign <n> workspaces to <profile name>`) and one chip `Clear profile` (label: `Clear the profile of <n> workspaces`). All chips are disabled when n = 0 or an apply is running on this host.

- **Assign to a profile**: applies immediately, no dialog. A wrong assignment is fixed by assigning again.
- **Clear profile**: never immediate. The bar swaps to an inline confirm row: `Clear the profile of <n> workspaces? This also removes <m> of them from a second profile if they have one.` (the second sentence only when some selected workspace carries two or more profile labels) with `Clear` (danger colour) and `Cancel`. Focus moves to `Cancel`. Reason: clearing loses information a mis-tap cannot reconstruct by hand (server env injection at launch uses memberships, `server/profiles.ts`). Any change of the selection closes the confirmation.

While running: the bar shows `Assigning <done> of <total>…` and chips are disabled. Select-mode toggles and row presses are ignored while running.

### 3.4 Result messages (exact copy)

Shown in a result card in the main scroll content (not pinned), replacing any earlier result. `<N>` etc. are integers, `<P>` is the profile name captured at press time (a later rename does not change an existing result), titles are `title ?? name`. When two profiles share a name, chips, confirm text and messages append ` (<id>)`. Workspace identity in lists is `<project title> / <workspace title>`; if two entries still read identically, a ` (<n>)` ordinal in list order is appended.

- All succeeded, assign: `Assigned <N> workspaces to <P>.` (singular: `Assigned 1 workspace to <P>.`)
- All succeeded, clear: `Cleared the profile of <N> workspaces.` (singular: `Cleared the profile of 1 workspace.`)
- Workspaces already in the requested state (checked against live labels) count as succeeded, with a second line `<K> already had this profile.` / `<K> already had no profile.` (omitted when K = 0). They are not written.
- Partial failure (assign): headline `Assigned <S> of <T> workspaces to <P>. <F> failed.` Then `Succeeded` (first 10 plus `and <m> more`) and `Failed` lists. The failed list shows the first 5 with a `Show all <F>` toggle; each entry is followed by ` - <reason>`. Both lists sit in a region with a bounded height (max 240) that scrolls internally.
- Partial failure (clear): `Cleared <S> of <T> workspaces. <F> failed.` Same lists.
- Total failure (S = 0): `Could not assign any of the <T> workspaces to <P>.` / `Could not clear the profile of any of the <T> workspaces.` Same failed list.
- **Retry footer**: `<R> failed workspace(s) still selected. Choose a profile above to try again.` where `<R>` counts only the failed workspaces that are **still selected** and so would be retried by the next press (`1 failed workspace still selected…`, `2 failed workspaces still selected…`). When none of them is selected the footer is not shown. It does not name a profile, so it stays correct after renames or duplicate names.

Failure reasons, always derived from the **observed** final labels (5.2), never from which write call rejected:
- `no change: <error message>` (or `unknown error` when the message is empty) when observation shows the workspace holds the profile labels it had before.
- `now has <names>; press again to fix` when it holds something that is neither the target nor what it had (for example two labels after a partial failure). Names are profile names (ids for removed profiles; `no profile` when it holds none). Shown in `statusDanger` with a leading `!`.
- `could not confirm the result; check this workspace and try again` when the workspace could not be re-read (offline).
- `workspace no longer exists` when `refresh()` yields null.
- `profile was removed` when the target profile no longer exists at that workspace's turn (5.4).
- `could not check the profile list; open Profiles and try again` when no Profiles screen is open to answer for the profile list (5.4).

The headline is a polite live region on Android, and is also announced through a toast.

### 3.5 Current profile text in select mode

`Home`, `Work`, `No profile`. A workspace carrying a label of a removed profile reads `No profile`. A workspace carrying two known labels reads the first known plus ` (2 labels)`.

### 3.6 Empty and degenerate states

- No workspaces on the host: `No workspaces yet.`; the Select button is hidden (it stays while select mode is on so it can be left).
- No profiles defined: profile chips absent, `Clear profile` stays. Helper text `Add a profile above to assign workspaces to it.`

## 4. Data model and settings

No new settings document and no change to an existing one.

- Source of truth stays the `profile:<id>` label on each workspace, written with `paseo.workspaces.ref(ref).setLabel(label, { assigned })` and verified with `refresh()` on the same handle (null when gone).
- `profilesSettings` (scope: **host**) is read only for the profile list and names. Profile ids and labels are host-specific, so every query, selection key, run and lock is scoped to one host id.
- Select mode, selection, run progress and the result are **per device, in memory** (selection and select mode per screen visit; run registry and last result per app session). Nothing is saved.
- Profile ids and labels reuse `profileLabel`, `profileLabelsOf`, `assignmentPlan` from `shared/profiles.ts`. No new id or label rule.
- **A workspace carries at most one profile label.** An assignment replaces the previous label with the new one (`assignmentPlan` adds the target and removes every other `profile:*` label, including labels of removed profiles); clear removes all of them.

### 4.1 Code structure

- `client/bulk-assign.ts` (no React): selection maths (`toggleKey`, `selectProject`, `pruneSelection`), the picker state (`PickState`, `prunePick`, `selectionAfterRun`), `runBulkAssign`, `summarizeBulk`, `retryCount`, `currentProfileText`, label-group helpers.
- `client/assign-lock.ts` (no React): per-workspace lock, the list of profiles a mounted Profiles screen publishes (`profileStatus`), `beginRemoval`, the per-host run and last-result state with `subscribe/getHostState`, `isProfileBusy`.
- `client/bulk-assign-ui.tsx`: the `useBulkAssign` hook and the select-mode components.
- `client/assign.ts`: `assignProfile` is the add-then-remove primitive; `assignProfileQueued` runs it under the shared lock after a live read, `removeLabelQueued` removes one label under the lock.
- `client/manage.tsx`: select mode UI, calls the runner. Remove-profile gets the busy check (5.4).

## 5. Edge cases and failure handling

### 5.1 Labels are read live, per workspace, just before its turn

The **plan for each workspace is computed from `io.readLabels` immediately before its first write** (inside the lock), via `assignmentPlan(liveLabels, next)`. Another device that removed `Work` first no longer causes a skipped add; an `unchanged` result is judged on live labels. The remaining window between that read and the write is covered by verification (5.2).

### 5.2 Observe, then report: no claim without verification

A rejected `setLabel` does not tell us whether the host applied it (connection lost after the host acted but before the ack). So **no outcome is based on which call rejected**. Per workspace, inside the lock:

1. `before` := live profile labels. Compute the plan. If it has nothing to do, outcome `unchanged`.
2. Write: the new label first, then the removals in plan order (a failure part way keeps the workspace in a profile). An assignment stops at its first rejected write; a clear keeps removing (purely subtractive).
3. Read the workspace again (once more after 500 ms if the read fails), whatever the writes reported. If its profile labels equal exactly the target (or none, for clear), outcome `assigned`, ignoring any rejection. If it cannot be read, `could not confirm the result`; if it is gone, `workspace no longer exists`.
4. Otherwise the outcome is failed: `no change: <error>` when the labels equal `before`, else `now has <names>; press again to fix`.

Nothing is written to repair a failed workspace and nothing is rolled back. The workspace is left as the host holds it, reported honestly, and stays selected. **A partial failure can leave a workspace with two profile labels** (the new one and one it had); the result names them, and the retry (`assignmentPlan` on the live labels is idempotent) removes the extra one, so after a retry that succeeds a workspace has exactly one profile label.

Worked examples (each is a test):
- `[Home, Work]`, assign Travel, remove Home OK, remove Work rejected: failed, `now has Work, Travel; press again to fix`; retry leaves `[Travel]`.
- `[Home]`, assign Work, add applied, remove Home applied but its ack lost: observed `[Work]` = target, so `assigned`.
- `[Home, Work]`, assign Home, the removal of Work rejected: failed `no change: <error>`.
- Another device adds Travel right after our write: failed `now has ...`, never claimed as success; retry ends on the target.

### 5.3 Partial failure and retry

- Outcomes are per workspace. The run never aborts early; every selected workspace is attempted.
- After the run, in the screen that started it, the selection becomes the failed workspaces that are listed at that moment (none when all succeeded), and select mode stays on. The selection is **derived from the outcomes of that run and the current listing only**. It is not stored with the result, so a screen opened later does not re-select anything, and a failed workspace that disappears and reappears is not selected again (3.2). The failures are still listed in the result card; the user selects them again by hand on a later visit.
- The result card persists until the next run replaces it or Done clears it. Retry uses any chip against the selection; the user may also change the selection first. Each run reads live labels, so a half-applied earlier attempt is repaired by idempotence.
- No effect watches snapshots to infer success or failure. Verification (5.2) is the only source.

### 5.4 Concurrency, coordination, revalidation, limits

- **Across workspaces**: bounded concurrency of 4, one constant.
- **Per workspace and across entry points**: every write sequence (bulk, sidebar single assign, profile-removal cleanup) holds `lock(hostId, key)`, a module-level promise chain, so two sequences for one workspace are strictly ordered even when started from different screens or after a remount.
- **Per-host run registry**: the screen subscribes with `useSyncExternalStore`. While a bulk run is active on the host, chips are disabled on every screen instance (a remounted screen included) and the sidebar's single assign is queued behind the per-workspace lock rather than refused. A second run cannot start while one is active (the runner refuses).
- **Revalidation at each workspace's turn**, inside the lock: the target profile must be `present` in the list the Profiles screen publishes (`profileStatus`), else the workspace is not written and fails `profile was removed`; with no Profiles screen mounted the answer is `unknown` and the remaining workspaces fail with the list message, because a deletion could go unseen. A run therefore cannot finish unattended once the screen is gone (accepted limit). `beginRemoval` marks a profile as removed from the press of Remove until the cleanup ends, and Remove is disabled while `isProfileBusy` (an assignment to that profile is running). A write already past its check when Remove is pressed, on a workspace that did not yet show the label, can still leave a hidden orphan label (accepted limit).
- A profile deleted and created again under the same id between a press and a workspace's turn is not detected (accepted limit; it was guarded by an epoch before the simplification).
- Leaving the screen or pressing `Done` does not cancel a run; the registry keeps it visible (3.1) and holds the result for the session.
- No selection cap. At 200 workspaces and concurrency 4 a run is roughly 200 to 800 calls (write plus verify reads); acceptable.

### 5.5 What happens to the sidebar

Nothing new. Writes update workspace snapshots as today, so the sidebar updates live. A project mid-run can appear under Multiple profiles for a moment.

## 6. Accessibility and phone layout

- **Pinned bar, bounded.** The bar is rendered once, pinned to the bottom of the screen container outside the main ScrollView. Row 1 is the summary plus `Clear selection`; row 2 is the chips in a single-line horizontal ScrollView, so twenty profiles or large text cannot grow the bar. Chip text uses `numberOfLines={1}` with a max width of about 160, while the accessibility label carries the full name. The confirm row replaces row 2 in place. The main content gets bottom padding measured from the bar's `onLayout`.
- **Results are not pinned.** The result card and its lists live in the main scroll; the lists use a max height of 240 with their own scroll, and the failed list collapses to 5 with `Show all <F>`.
- **Keyboard.** The bar is hidden while a text input on the screen has focus.
- **Touch targets**: minimum 44 by 44 for rows, project toggles, chips, `Cancel`, `Clear`, `Show all`.
- **Roles**: row is `accessibilityRole="checkbox"` with `accessibilityState={{ checked, disabled }}` and label `<title>, <current profile text>`. Project toggles and chips are `button`.
- **Announcements.** `accessibilityLiveRegion="polite"` works on Android only, so the headline is also announced through a toast (`useToast`). Progress is announced at start, at completion and at 50% for runs over 20.
- **Focus recovery.** Pressing a chip moves focus to the summary before the chip is disabled; after the run, focus goes to the first profile chip (the `Clear profile` chip after a Clear, or when there are no profiles, the summary when nothing is selected). When the confirm row opens, focus goes to `Cancel`; on dismissal it returns to `Clear profile`. When another device removes a profile while in select mode, focus moves to the summary.
- **Not colour-only**: `☑` glyph plus accent background; failure rows use `!`; the danger `Clear` confirm button also carries text.
- Only SDK/React Native primitives already used in `manage.tsx`. No comment in `client/` may contain the audited words (the CI audit is a plain grep, comments included).

## 7. Out of scope

- Bulk archive, pin, move between projects and other bulk actions.
- Select by search or filter, ranges, drag-to-select, keyboard shortcuts.
- Bulk assign from the sidebar view or context menus. (The sidebar's single assign gains the shared lock only.)
- Persisting selection, select mode or the result, or syncing them between devices.
- Changing the single-row chips, the assignment model, the label format, or how `projectSections` resolves mixed projects.
- Batching label edits into one host call: the SDK offers only per-label `setLabel`. The runner's `io.write` seam lets a batch API replace it later.
- Server-side changes and manifest or version changes.
- Cancelling a running apply.
- Automatic repair or rollback of a failed workspace (see 8).
- A host chooser (the screen acts on its own host).
- Undo (see 8): **a possible later feature**.

## 8. Undo and rollback were cut

The first design offered Undo after every run and rolled a workspace back when a write failed. They were removed because every multi-device edge case needed another layer of guarding, and each layer produced new findings in review: epoch checks for a profile deleted and created again under one id, foreign-change detection to decide what Undo may touch, label-order restoration, checks that a restoring add does not resurrect a deleted profile, a discard confirmation tied to the Undo record, and more. Six review rounds kept finding races between devices, and the feature had grown to about 3,500 lines (`client/bulk-assign.ts` 675, `client/bulk-assign-ui.tsx` 604, `tests/bulk-assign.test.ts` 1444 lines) for a convenience, not for the core job.

What stays: select mode, select all in a project, assign many workspaces to one profile or clear their profile in one action, per-workspace success and failure reporting, and Retry on the failures. What is given up: after a run the user cannot restore the previous profiles with one press, and a failed workspace is not repaired automatically; it is reported with the labels it holds and retried by pressing a profile again.

**Possible later feature: Undo.** If it comes back it needs its own design for the multi-device cases above (what Undo may touch when another device changed a workspace after the run, profiles deleted or created again, label order) before any code; the runner's outcomes would then have to carry the labels read before each write.

## 9. Alternatives considered and rejected

1. **Always-on checkboxes (no select mode).** Rejected: doubles the visual weight of every row for the common one-off assign.
2. **Long press to enter selection.** Rejected as the only entry: long press already opens a context menu in the sidebar and is undiscoverable on desktop.
3. **Per-row dropdown plus "apply to selected".** Rejected: more steps, needs a new picker.
4. **Confirm dialog before every apply.** Rejected for *assign*, accepted for *Clear profile* (3.3).
5. **Fully parallel or fully sequential writes.** Rejected, see 5.4.
6. **Remove first, then add.** Rejected: a failure after the remove leaves the workspace in no profile. Add first keeps "a failure keeps you in a profile", at the price that a partial failure can show two labels until the retry.
7. **Leave failed items unselected and only list them.** Rejected: retry would mean re-selecting by hand.
8. **A new `bulk` settings document.** Rejected: nothing to persist.
9. **Roll back all succeeded workspaces when any fails.** Rejected: no transaction primitive; per-workspace reporting is the goal.
10. **An effect that watches workspace snapshots for duplicate labels after a run.** Rejected: snapshot arrival order versus call resolution is not guaranteed. Direct verification with `refresh()` replaces it.
11. **Undo and per-workspace rollback.** Built and removed, see 8.

## 10. Test plan

All in vitest under `tests/bulk-assign.test.ts`, with the pure logic in `client/bulk-assign.ts` and `client/assign-lock.ts` tested against a fake host: an in-memory label store per workspace, `io.readLabels`, `io.write`, fault injection in **both** modes (`reject-before`: the call fails, nothing applied; `reject-after`: applied, then the call rejects, a lost ack), `unreadable`, and `externalWrite` to model another device. No React rendering: the project has no render harness, so the hook's effects have no automated test; their pure parts are tested. `tests/bulk-assign-audit.test.mjs` reads the client sources for the audited tokens.

- Selection: toggle, select-all per project (not across projects or hosts), select-all becomes clear, pruning to listed keys and pruning that stays pruned.
- Selection after a run: the failures that are listed now, none when all succeeded, a failed workspace that vanished is not selected and stays out when it returns.
- Retry wording: the count and the footer cover only failed workspaces that are still selected, no footer at 0.
- Runner success: each workspace once from a live read, `unchanged` writes nothing, clear removes every profile label and nothing else, idempotence, **no workspace ends with two profile labels** after assigning many workspaces with mixed starting labels.
- Failure handling: reject-before and lost-ack cases, a partial failure that reports `now has ...` and ends on one label after a retry, a property test over starts, targets, fault modes and call indices (the outcome matches the host, a retry always ends on exactly the target), unreadable workspace, a verification read that fails once and is retried, clear continuing past a failed removal, one failure among many, empty error message.
- Concurrent writers: a label removed or added by another device, two runs on overlapping workspaces serialize per workspace, a sidebar assign queued behind a bulk write.
- Revalidation and scope: a profile removed while queued fails the rest with zero writes, `isProfileBusy`, locks and registry per host, the profile list answers `unknown` once the screen is gone, removal in progress blocks assignments, removal cleanup reads live labels, one screen closing does not withdraw another's list.
- Concurrency and progress: never more than four in flight with the add before the removals, progress once per workspace, a second run refused.
- Messages: exact copy, collapsing at 10 and 5, identities, duplicate profile names, press-time name, unknown-error fallback, `currentProfileText`.
- Screen decisions: the Clear confirmation closes on every change of the selection, label order per workspace, focus helpers, host filtering before grouping.

Manual checklist (no native harness exists): phone-width and landscape, 20 profiles with long names, system large text, on-screen keyboard open then closed; select a project of 6, assign, kill the network mid-run, confirm the card lists failures and only they stay selected; clear confirm focus lands on Cancel; VoiceOver and TalkBack: summary count, chip label with count, result headline announced, focus after run; web keyboard: Tab reaches rows, chips, confirm, and Enter/Space toggle a row.

## 11. Rollout

- CHANGELOG, under `## [Unreleased]` only.
- README and OVERVIEW: one sentence each describing Select mode.
- No version change, no manifest change, requires Paseo 0.17.4.
- New state: select mode and selection per device, in memory; run registry and last result per device, per app session, in memory. No settings document changes.

## 12. Open questions (not resolvable from the repo)

1. `setLabel` on a missing workspace: reject or silent resolve? Either way `refresh()` returning null is the source of truth for `workspace no longer exists`; probe on a live 0.17.4 host.
2. Does `refresh()` hit the host or return a cache? Verification needs a real read.
3. Is concurrency 4 safe on the daemon (rate limits)? One constant.

## 13. Review log

Reviewer findings and decisions. The first review (12 findings) was checked against the code and none was rejected:

1. critical, uncertain writes before compensating: **Accepted.** Outcomes come from re-read labels, never from which call rejected (5.2).
2. critical, Clear is irreversible and unconfirmed: **Accepted.** Clear gets an inline confirm with focus on Cancel (3.3). The Undo that was added with it was cut later (8).
3. high, host scope: **Accepted.** All queries, selection, runs and locks are keyed by host id (4).
4. high, rollback of `[Home, Work]` assign Travel: **Superseded.** Rollback was cut (8); the case is now reported as `now has Work, Travel` and repaired by the retry.
5. high, stale plan when another device removed Work: **Accepted.** The plan comes from live labels at each workspace's turn (5.1).
6. high, queued writes recreating orphans after Remove: **Accepted.** Revalidation at each turn plus a Remove button disabled while the profile is busy (5.4).
7. high, multiple entry points and remount overlap: **Accepted.** The shared lock and the run registry (5.4).
8. high, runner inputs: **Accepted.** Items come from one host-filtered workspace snapshot; the runner receives `io` seams (4.1).
9. medium, late snapshot misread as another device: **Accepted.** No snapshot-watching effect (alternative 10).
10. medium, ambiguous titles and names: **Accepted.** `<project> / <title>` with ordinals, duplicate profile names with ` (<id>)`, name captured at press time (3.4).
11. medium, unbounded layout: **Accepted.** Bounded bar, results in the scroll with a 240 max height (6).
12. medium, accessibility on iOS, focus, targets: **Accepted.** Toast announcement, explicit focus recovery, 44 targets, manual checklist (6, 10).

Review rounds 2 to 6 produced about 40 further findings, almost all of them multi-device races in Undo and rollback (undoing another device's change, restoring a label of a profile deleted and recreated, label order on restore, order of restoring adds, foreign-change detection, discard confirmation scope, the epoch and `noUndo` machinery). Fixing each added another guard and the next round found a gap in it, so the decision was to cut Undo and rollback (8) instead of continuing. The findings that did not depend on them were kept:

- The Remove-profile flow counts carriers on the screen's host only; `beginRemoval` blocks assignments from the press of Remove until cleanup ends; cleanup removes each label under the workspace lock after a live read.
- The newest published profile list answers while any screen is mounted; closing one screen cannot revive an older list; with no screen mounted a run stops writing.
- The picker's selection and the Clear confirmation are one `PickState`, so a change of the selection closes the confirmation; the stored selection is pruned by an effect.
- The end of a run and its result are published in one update, so focus recovery sees the final state.
- Label groups are keyed by workspace, position and label, so label order survives; the sidebar's queued single assign reads live labels and does nothing when it cannot.
- Focus moves to the summary when another device removes a profile in select mode; the typing flag is cleared when the editor closes or its profile disappears.

### Simplification review (Undo and rollback cut)

- Removed: Undo and its record, rollback of additions, foreign-change detection (`noUndo`), the epoch checks (`profileEpoch`, `profileChangedSince`, the `since` of a press and of the queued single assign), `profileRemoving` checks on restoring adds, the restore target, the discard confirmation, `doneAction`, `undoPlan`, `discardIsActive` and the tests and spec text that covered only them.
- Fixed with the cut: **pruning and retry keys.** The retry keys used to be stored with the result and adopted by any screen that mounted later (guarded by a `dismissedResults` set), so a failed workspace that disappeared and returned across a remount was selected again from stale session state. The selection is now derived from the outcomes of the run and the current listing only (`selectionAfterRun`), the stored selection is pruned permanently (`prunePick`), and nothing is adopted from the session record. Tests: a failed workspace that vanished is not selected and stays out when it returns.
- Fixed with the cut: **retry wording.** The footer said `Failed workspaces are still selected` for all failures; it now counts only the failed workspaces still selected (`retryCount`, `retryFooter`) and disappears when none is. Tests: counts 2, 1 and 0.
- Kept and tested: a workspace carries at most one profile label, including after a partial failure (reported honestly, two labels possible until the retry) and its retry.
- Size: `client/bulk-assign.ts` 675 to 452 lines, `client/bulk-assign-ui.tsx` 604 to 534 lines, `tests/bulk-assign.test.ts` 1444 to 891 lines (`client/assign-lock.ts` 185 to 149 lines).
- Known gap accepted with the cut: a profile deleted and created again under the same id between a press and a workspace's turn is not detected.
