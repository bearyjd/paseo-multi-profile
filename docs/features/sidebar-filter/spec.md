# Sidebar filter

Status: design, no product code yet. Branch `feat/sidebar-filter`.

## 1. Problem

"Workspaces by profile" lists every non-background workspace as profile > project > workspace. With many projects the tree is long, and the only ways to narrow it are the profile chips (coarse) and collapsing nodes by hand (persisted, so it keeps changing the device's saved layout). There is no way to find "the workspace called `login-fix`" without scrolling and expanding. On a phone this is worst: the sidebar is a narrow list and scrolling is slow.

A text filter at the top of the view fixes this without touching any stored setting.

## 2. User-visible behaviour

### 2.1 The input

- A single-line text input sits directly below the chip row (All, Recent, Pinned, profiles) and above the tree or list. It is always shown once the profile settings have loaded (the existing "Loading profiles…" and "Profile settings could not be read." states replace the whole view, so the input is not shown then).
- Placeholder and accessible label: `Filter workspaces` (the label and the placeholder are the same text).
- When the input has text, a clear button appears at its right edge. Its accessible label is `Clear filter`. It empties the input and returns focus to the input.
- Pressing Escape in the input clears it (web and desktop keyboards). On a phone the clear button is the way.
- Submitting (Enter or the keyboard's search key) does nothing except dismiss the keyboard; filtering is live on every keystroke. No debounce: matching is an in-memory substring test.
- The input is limited to 100 characters, with auto-correct, auto-capitalise and spell check off.
- The tree's `ScrollView` gets `keyboardShouldPersistTaps="handled"`, so with the keyboard open the first tap on the clear button, `Clear filter` button, a chip or a row acts at once instead of only dismissing the keyboard. After clearing, focus returns to the input (so on a phone the keyboard stays up). Verified manually (test 27).

### 2.2 Matching

- Two values are derived from the input: the display text (trimmed only, original case, used in copy such as `matches "MyAPI"`) and the needle (display text after NFC and lower-casing, used only for matching). Copy helpers receive the display text, never the needle. Below, "the needle" is the second value.
- The needle is the input text trimmed of leading and trailing whitespace and lower-cased. If the trimmed text is empty there is no filter (identical to today's view, byte for byte).
- Matching is a case-insensitive substring test, literal (no regular expression, no wildcards, no word splitting; `my app` matches a name containing `my app`, not `my` and `app` separately). Both sides are put through `normalize("NFC")` and `toLowerCase()` (not the locale-dependent variant).
- A workspace matches when the needle is in its displayed label (`title ?? name`, the same text its row shows) or in its project's display name (`projectDisplayName`, the text the project header shows).
- Rules for what is kept:
  - A workspace whose own label matches is kept.
  - A project whose name matches keeps all its (non-background) workspaces.
  - A project whose name does not match keeps only the workspaces whose label matches.
  - A project with no kept workspace disappears. A profile section with no kept project disappears.
- Profile names (Home, Work, Multiple profiles, Unassigned) and branch names are not matched (see sections 6 and 7, item 8).

### 2.3 How it composes with the existing views

- The filter applies on top of the selected chip and never changes it. It writes nothing: not `active`, not `collapsed`, not `showUnassigned`.
- All or a profile chip: the tree is built exactly as today (sections are decided from the unfiltered workspaces, so a project does not jump from Multiple profiles to Home just because only its Home workspaces match), then pruned to the kept workspaces. Section, project and workspace counts shown in the headers are the kept counts.
- Recent: the list is first cut to the Recent limit (the N most recent, as today), then filtered. So Recent with a filter means "of my N most recent, those that match". The Recent limit is not raised to compensate.
- Pinned: the pinned list is filtered.
- In Recent and Pinned the match uses the same label and project name as above, because those rows also show the project name.
- Mixed-profile projects (corrected after review): `projectSections` keeps a project whole when it spans the selected profile and another one, and lists it under Multiple profiles, so the unfiltered Home chip already shows its Work workspaces. The filter only prunes what the chip shows, so a Work-only match in such a project is shown under Multiple profiles with only that workspace kept, under All and under Home alike. The filter never reveals a workspace the unfiltered chip hides, and never hides one by chip rules. Covered by a regression test on `projectSections` plus `filterSections` with the selected-profile chip.
- Activity badge: a project's `Active` badge is project-wide (computed from the unfiltered group's workspaces), not match-only, so filtering to an idle workspace does not hide that another workspace in the project has running subagents. Both agent-derived and provider-reported activity feed the same set as today.

### 2.4 Expansion

- While a filter is active, every profile section and project that is still shown is rendered expanded, regardless of the saved `collapsed` set. Saved collapsed state is not modified and returns exactly as it was when the filter is cleared.
- Any change to the display text (including clearing) also resets transient row state that must not survive a changed result set: the open row menu and any armed archive confirmation. Rows are keyed by workspace, so a row such as `login-fix` stays mounted when the text goes from `login` to `fix`; mounted-row state would otherwise survive and the next tap would archive it. Mechanism: the filter view passes a `resetToken` (a counter incremented on each text change) to rows, and the row clears `open` and `confirmArchive` in an effect on it (or the row key includes the token only for the confirm state; implementer's choice, tested by the source test below).
- The user can still collapse a node while filtering. That choice is kept in memory only (a set of node keys), is not saved, and is dropped whenever the filter text changes or is cleared. While a filter is active, the header tap handler routes only to this temporary set, never to `toggle` (which saves); a pure helper `nextCollapse(filtering, saved, temporary, key)` returns which set changes and is unit-tested, including repeated taps and chip switches (a chip switch also drops the temporary set). Reason: otherwise a tap on a header during filtering would either do nothing or silently change the saved layout.

### 2.5 Result summary and empty state

- The footer line that already reads `N workspace(s) shown` keeps its wording when no filter is active. With a filter it reads `N workspace(s) match "<trimmed text>"`, singular `1 workspace matches "<text>"`, and still appends the existing `, K background workspace(s) hidden` clause. The `<text>` is shown truncated to 40 characters with a trailing `…`.
- Announcements are per platform (see section 5); the footer is also kept as plain visible text so it is available to every reader by navigation.
- When a filter is active and nothing is kept (tree, Recent or Pinned), the list area shows, in the muted text style:
  - message: `No workspaces match "<trimmed text>".` (same truncation)
  - a button, label and visible text `Clear filter`, which empties the input and returns focus to it.
  The footer still renders (`0 workspaces match "<text>"`), so there is a single place that states the count.
- Precedence, decided by a pure `emptyKind(unfilteredCount, keptCount, needle)` returning `none`, `initial` or `filtered`: `initial` (the existing `No recent workspaces yet.` or `No pinned workspaces yet.`) when the list is empty before filtering, whatever the text. `filtered` (the filter message and button) when the unfiltered list is non-empty, a needle is active and nothing is kept. If the last pinned workspace is unpinned while a filter is active the list becomes empty before filtering, so `initial` wins and the stale filter message is not shown (the input stays visible and can be cleared). Live-emptied and never-populated lists therefore read the same. Tree view: no workspaces at all keeps today's behaviour; filtered-empty uses the filter message.

## 3. Data model and scope

- No settings document is added or changed. `profilesSettings` (host), `activeSettings` (device), `recentSettings` (device) and `workspaceHistorySettings` (device) are untouched. No schema version changes, no migration, no server change.
- The filter text is per device and per session: React state inside `ProfileSidebarView`, initial value empty. It is not persisted and not shared between devices, windows, or two views of different hosts (each view instance owns its own state; no module-level store).
- New pure module `client/sidebar-filter.ts` (no host imports other than types, so vitest can test it):
  - `normalizeFilter(text: string): string | null` returns the trimmed, NFC, lower-cased needle, or null when blank.
  - `matchesFilter(needle: string, text: string): boolean`.
  - `keepSet(workspaces, needle)` and `composeList(refs, limit, keep)` are the production predicate and composition (see below), exported so tests exercise the real code.
  - `filterSections<S>(sections: S[], keep: ReadonlySet<string>): S[]` prunes each section's `groups[].items` to refs whose `key` is in `keep`, drops empty groups and sections, and recomputes `count` from the kept items. Group objects keep their `key`, `title`, `color`.
  - `filterRefs<R extends { key: string }>(refs: readonly R[], keep: ReadonlySet<string>): R[]`.
  - `filterSummary(shown, needle, hidden)` and `emptyMessage(needle)` produce the exact copy in 2.5 and truncate the echoed text.
- How the kept set is computed: group items are only refs, and names are in snapshots, so the view runs one extra `useWorkspaces` query whose `where` is the pure production predicate `workspaceMatches(needle, workspace)`: `!workspace.background` and (`matchesFilter(needle, workspace.title ?? workspace.name)` or `matchesFilter(needle, workspace.projectDisplayName)`). The result's `key`s become the set. A project-name match keeps all the project's workspaces because every workspace in the project passes the project-name test; no separate project query is needed.
- Cost correction: with no needle the query uses `where: () => false`, but the SDK (0.17.4, `dist/client/query.js`) still runs `snapshots.filter` and calls the predicate once per workspace, so an idle sidebar is not free; it is one cheap constant-time call per workspace. This is accepted (the existing five queries already do the same), and a responsiveness check on a 2,000-workspace list is added (test 21b). If it proves slow, the fallback is to compute the set from the existing `groups` plus a name lookup in a `useMemo` that returns an empty set immediately when there is no needle.
- Recent composition is one function, `composeList(refs, limit, keep)`: slice to the limit first, then `filterRefs`. The view must call it, not slice inline; test 13 calls it.
- Degraded settings: Recent's limit comes from `recentState`, falling back to `DEFAULT_RECENT_LIMIT` (the existing behaviour) when history or Recent settings are unreadable or loading. The filter does not change that. A user whose saved limit is 20 may therefore see fewer Recent matches while degraded; the view shows a one-line muted note `Recent limit unavailable, showing the default.` under the input when `active === RECENT` with a needle and `recentState.status !== "ready"`, and the list recovers on its own when settings load, with the query still active. Tested via the pure `recentLimit(state)` helper.
- `projectSections` is not changed and keeps receiving the unfiltered groups. `filterSections` runs on its output, so `projectSections` and its tests are unchanged.
- Profile ids and labels: the feature neither reads nor writes profile ids or labels, so the rules in `shared/profiles.ts` are not touched.

## 4. Edge cases and failure handling

- Whitespace-only input: treated as no filter; the clear button still shows because the input has text.
- Regex or glob characters (`.*`, `(`, `[`): matched literally; never throw.
- Very long paste: the input truncates to 100 characters.
- Non-ASCII and combining characters: NFC plus `toLowerCase` makes `é` typed as two code points match `é` stored as one. No accent folding (`e` does not match `é`).
- Live changes while a filter is active (workspace created, renamed, archived, moved to another profile, background flag changes, pinned): the query is reactive, so the result updates. Archiving the last match shows the empty state.
- A row's open menu or pending archive confirmation is local to the row. A row that unmounts loses it, but a row that stays mounted across text changes would keep it, so section 2.4 resets both on every text change. A pending confirmation is also never left armed across a filter change.
- Profile assignment and other row operations: assignment adds the new label first and then removes the old ones (`client/assign.ts`), so a failure between the two leaves both labels. If the filter changes meanwhile and the row unmounts, a row-local error would vanish. The in-flight state and the error therefore live in `ProfileSidebarView`, not the row; the error shows in a dismissible muted line above the list (outside filtered rows) and is cleared when the next operation starts (or dismissed), and names the workspace. Moves, pins and archives run through one view-level guard per workspace, so a second request while one is running is ignored even if its row was filtered out and came back; the text and its dismiss button are separate controls so a screen reader reads the failure. The async operation itself continues after the row unmounts. Test: `assignProfile` with a handle whose removal rejects reports the error and leaves the add applied, and the view-level reporter receives it.
- Selected profile removed on another device: `resolveActive` falls back to All as today; the filter simply applies to that.
- Settings still loading, invalid, or failing: unchanged. The input is not rendered, and the filter state is kept (hooks run before the early return) so a transient reload does not lose the text.
- Filter text matches only background workspaces: they are excluded as today, so the empty state shows; the footer's hidden-background clause stays accurate.
- Pruned group with zero items never reaches `ProjectHeader`, which reads `group.items[0]`; `filterSections` guarantees non-empty groups.
- The view is remounted by the host (for example when the sidebar closes on a phone): the filter resets to empty. This is acceptable for "session only". See open question 1.

## 5. Accessibility and phone layout

- Input: `accessibilityLabel="Filter workspaces"`, `returnKeyType="search"`, an input role of search where the platform supports it. The clear button is a `Pressable` with `accessibilityRole="button"` and label `Clear filter`; it is in the tab order immediately after the input.
- Keyboard: Tab order is chips, input, clear button, then the tree. Escape clears. Enter dismisses the keyboard. Nothing in the filter traps focus, and clearing returns focus to the input.
- Screen reader, per platform: `accessibilityLiveRegion="polite"` on the footer covers Android (TalkBack); it is Android-only. On iOS (VoiceOver) the count is announced with the SDK/RN accessibility announcement API, debounced about 600 ms after the last keystroke so it does not interrupt typing, and only when the count or the empty state changes. On desktop web the footer carries `role="status"` where the shim supports it. A visually hidden status text alone is not relied on. The input is labelled; the empty message is plain text above the footer and the `Clear filter` button is reachable by swipe. If the SDK exposes none of these, the footer stays plain visible text and this is recorded as a known gap, not hidden.
- Tree headers keep their existing `Collapse X` and `Expand X` labels and `expanded` state, so auto-expanded groups announce as expanded.
- Touch targets: the input is at least 44 high; the clear button is at least 32 by 32 (the same as the pin button) with the glyph from the SDK's `Icon` (`X`) rather than a text character.
- Font size 16 or larger in the input so mobile web does not zoom on focus; 14 would match the row text but invites zoom.
- Phone: input is full width with 12 horizontal padding (the same as the chip row) and does not wrap. Footer text and empty message wrap.
- Mobile safety audit (applies to every new and changed file under `client/`): the new code uses only `react-native` primitives (`TextInput`, `Pressable`, `View`, `Text`) and the SDK `Icon`. CI greps `client/` for the text `document.`, `window.`, `localStorage`, `navigator.`, `className=` and `onClick=`, comments included. Comments must therefore avoid even ordinary prose such as a sentence ending in "document." or "window." (write "settings file" or "the host's pane"). Escape handling uses the input's key event (`nativeEvent.key`), nothing from the browser.

## 6. Out of scope

- Persisting the filter, remembering it across restart or syncing it between devices.
- Fuzzy matching, multiple terms, regular expressions, accent folding, highlight of the matched text.
- Matching profile names, branch names, agent titles, labels, paths or workspace ids.
- A keyboard shortcut to focus the filter, or a Command Center entry.
- Filtering the Profiles screen's workspace assignment list (a separate screen with its own list; a later change).
- Changing the Recent limit semantics, the `collapsed` model, or the server.
- Screenshots (README TODO comments stay).
- Virtualisation or other performance work beyond the responsiveness check (test 21b); the tree is rendered in a plain scroll view today.
- Reordering `assignProfile` (remove first) or making it transactional: deferred; the filter only requires that failures be surfaced outside filtered rows.

## 7. Recommendations and rejected alternatives

1. Do not persist the filter (the request says session only). Rejected: a new device document, because a stale filter that hides the whole tree after a restart looks like a broken sidebar and needs the settings machinery (versions, revision conflicts).
2. Keep the text in `useState`. Rejected: a module-level store, because it is shared across view instances and leaks one host's search into another's. If open question 1 shows the host remounts on every navigation, the fallback is state scoped to an instance identity (for example a store keyed by the view's host id, held in a ref-counted map), never a bare module global.
3. Filter after `projectSections`, with sections decided on unfiltered data. Rejected: filtering the groups before `projectSections`, because the project would be classified from only its matching workspaces and could jump from Multiple profiles to a single profile as the user types.
4. Match project name OR workspace label, and a project-name match keeps the whole project. Rejected: matching only workspaces (a user typing a project name would get an empty tree) and requiring both to match (nothing would match across levels).
5. Auto-expand by overriding `collapsed` at render time. Rejected: writing expanded state to `activeSettings`, which would permanently change the device layout and cause a save per keystroke.
6. Session-only collapse override cleared when the text changes. Rejected: ignoring taps on headers while filtering (feels broken), and saving them (clobbers saved layout).
7. Recent: filter after the limit. Rejected: filtering before the limit, because then "Recent" would no longer mean the N most recent and the result would change with the limit.
8. Do not match branch or profile names. Rejected: matching them, because the filter is described by names of projects and workspaces, and branches would produce hits the user cannot explain from the row title. Easy to add later in `matchesFilter` callers.
9. Live substring matching with no debounce. Rejected: debounce or deferred values, which add latency for a test over a few hundred strings; revisit only if profiling shows a problem.
10. Header counts show kept counts, not `kept of total`. Rejected: `2/5`, which crowds the header on a phone; the footer states the filtered total.
11. Use a labelled `TextInput` plus an SDK `Icon` clear button. Rejected: a host search component (the SDK 0.17.4 UI exports do not include one) and any DOM element.

## 8. Changelog and docs

- CHANGELOG.md, under `## [Unreleased]` only: `- Profiles sidebar: a filter box above the tree narrows projects and workspaces by name (case-insensitive substring), auto-expands what matches and offers a Clear filter button when nothing matches. It applies on top of the selected profile, Recent and Pinned, and is kept per device for the session only.`
- README.md: one bullet in "How profiles, Recent and Pinned work" for the filter, and the filter listed as per device and session only (not stored) in "Per device versus per host".
- OVERVIEW.md: one sentence in the first paragraph after the switcher sentence. No version number or release section is edited.

## 9. Test plan

vitest here runs pure functions in a node environment (no component renderer), so behaviour is split into pure functions in `client/sidebar-filter.ts` tested in `tests/sidebar-filter.test.ts`, plus a manual check in a live Paseo for the parts that are rendering.

Automated (`npm run check`):

1. `normalizeFilter` returns null for empty and whitespace-only text, protecting "blank means no filter".
2. `normalizeFilter` trims and lower-cases `"  Meute "` to `"meute"`, protecting case-insensitive matching.
3. `matchesFilter` finds a substring in the middle, start and end of a name, protecting substring semantics.
4. `matchesFilter` does not match across separate words (`"my app"` against `"my-big-app"` is false), protecting the no-tokenising rule.
5. `matchesFilter` treats `.*`, `(`, `[` and `\` literally and never throws, protecting regex safety.
6. `matchesFilter` equates NFC and NFD `é` and does not match `e` to `é`, protecting Unicode rules.
7. `filterSections` keeps matching workspaces under their original project and profile section with the group `key`, `title` and `color` unchanged, protecting "keeps matching workspaces under their project and profile".
8. `filterSections` drops groups and sections that end up empty and recomputes `count` from kept items, protecting header counts and the non-empty-group guarantee `ProjectHeader` relies on.
9. `keepSet` over snapshots (the production predicate): a project-name match keeps all of that project's non-background workspaces, a label match keeps only that workspace, a background workspace is never kept even when its name matches, and title is preferred over name for the label. Then `filterSections` with a full keep set returns the group unchanged in order. Protects the project-name path against a predicate that ignores project names or matches background workspaces.
10. `filterSections` on `projectSections` output for a project spanning Home and Work, keeping only a Home workspace, leaves the project under Multiple profiles, protecting "sections are decided from unfiltered data".
11. `filterSections` with an empty keep set returns an empty array, protecting the empty state trigger.
12. `filterRefs` preserves the order of the input list (pinned order, Recent order), protecting list ordering under a filter.
13. `composeList` (the production function, not a test-local slice) with a limit of 2 and a matching workspace at rank 3 returns nothing for it, and returns at most the limit, protecting "filter applies on top of Recent" and that Recent is filtered after limiting.
14. `filterSummary` and `emptyMessage` take the display text, so `"  MyAPI  "` is echoed as `MyAPI`, mixed case is preserved and Unicode (including a surrogate pair at the cut) is truncated without splitting a character. `filterSummary` returns `3 workspaces match "api"`, `1 workspace matches "api"`, appends `, 2 background workspaces hidden`, and truncates a 60-character text to 40 characters plus `…`, protecting the footer copy.
15. `emptyMessage` returns `No workspaces match "zzz".` and truncates a long needle, protecting the empty-state copy.
16. `projectSections` tests continue to pass unchanged, protecting the claim that the grouping function is not modified.
17. A source test (the existing script-test style) reads `client/sidebar-filter.ts` and `client/sidebar-view.tsx` and asserts none contain `document.`, `window.`, `localStorage`, `navigator.`, `className=` or `onClick=`, so the audit fails locally before CI, protecting the mobile safety constraint (including comments).
18. `nextCollapse` (pure): while filtering, a header tap changes only the temporary set and never the saved set; repeated taps toggle it; a text change or chip switch clears it; with no filter it changes the saved set exactly as today. A source test also asserts the header handler used while filtering is not `toggle`. This replaces counting `activeState.save(` occurrences, which would pass even if filtered taps were routed through `toggle`.
19b. `emptyKind` covers the three cases: initially empty (with and without a needle, including unpinning the sole pinned workspace while filtering) is `initial`; non-empty with zero matches is `filtered`; non-empty with matches is `none`.
19c. `recentLimit` falls back to the default when Recent settings are loading or invalid and uses the saved limit when ready, and the note shows only for Recent with a needle in the degraded state.
19d. `assignProfile` partial failure: add succeeds, removal rejects; the rejection propagates, the added label is not rolled back, and the sidebar's view-level error reporter (a pure `reportOperationError` helper) receives it independently of any row.
19e. A source test asserts the row's menu and archive-confirm state is cleared when `resetToken` changes, and a pure `shouldResetRows(prevText, nextText)` is true on any change.
19. A shared/profiles check (existing tests) still passes with no change to `shared/profiles.ts`, protecting "no settings document is touched".

Manual in a live Paseo (live-test playbook), one pass on desktop and one on a phone:

20. Type part of a project name: only that project shows, expanded, with all its workspaces; clearing restores the prior collapsed layout exactly.
21b. Large list: with a synthetic 2,000-workspace snapshot, `keepSet` with no needle and with a needle each finish in well under 50 ms in vitest (a generous bound that catches an accidental quadratic), and typing stays responsive on a phone in a large host.
21. Type part of a workspace name: only matching workspaces show under their project and profile; the profile chip is unchanged.
22. Choose Recent, then Pinned with a filter active: rows filter, chip stays selected, the empty message differs from `No recent workspaces yet.`
23. Type text with no matches: the message and `Clear filter` show; pressing the button empties the input and focuses it.
24. Escape clears on desktop; Tab order is chips, input, clear, tree.
25. With VoiceOver, TalkBack and a desktop screen reader: the input is announced as `Filter workspaces`; TalkBack announces the count through the live region; VoiceOver announces it through the announcement call after typing pauses, not on every keystroke; desktop announces via the status role or navigation. Record any platform that does not.
26. Collapse a header while filtering, change the text: the header is expanded again; the saved collapsed layout in the settings is unchanged after clearing.
27. Phone: the input is full width, the keyboard does not zoom the page, with the keyboard open one tap on the clear button clears the text and keeps focus (no first tap that only dismisses the keyboard), and note whether leaving and reopening the sidebar keeps the text (open question 1).
28. Archive the only matching workspace: the empty state appears with no error.
29. Arm an archive confirmation on `login-fix` while filtering `login`, change the text to `fix`: the row is still shown but the confirmation is reset and one tap only re-arms it.
30. Assign a workspace to a profile and change the filter so it disappears mid-operation: no extra stale error, and any failure shows in the view-level error line.

## 10. Open questions

1. Does the host unmount the sidebar view when it closes on a phone or when a workspace is opened? If so the filter resets on every navigation. The repo cannot tell. Plan: ship with `useState` and check in manual test 27; if it is lost every time, move the text into state scoped to the view's host identity (still session only, never a bare module global).
2. Does SDK 0.17.4's `react-native` shim honour `accessibilityLiveRegion` and `returnKeyType` on every host target, and does `Icon` accept `name="X"`? The type files do not show it. Test 25 and a typecheck decide; fallback is plain visible footer text (no live region) and a text `×`.
3. Does the host render the plugin view inside a scroll container that would scroll the input out of sight on a long tree? If yes, consider a sticky header for chips plus input (`stickyHeaderIndices`), which is a layout change to be agreed separately.

## 11. Review log

Findings from the design review and the decision on each.

1. High, assignment error lost when a row unmounts (`client/assign.ts`, `server/profiles.ts`): accepted. In-flight state and error move to `ProfileSidebarView` and show outside filtered rows (section 4); partial-failure test 19d and manual test 30 added. Reordering `assignProfile` itself is deferred (section 6): add-first avoids a profile-less window and the filter only needs failures surfaced.
2. High, armed archive confirmation survives a text change because the row stays mounted: accepted. Verified in code (`confirmArchive` is row-local `useState`, rows keyed by workspace). Section 2.4 and 4 reset menu and confirmation on any text change; tests 19e and 29.
3. High, module-level store fallback shares search across host views: accepted. Sections 3, 7.2 and 10.1 now use component-local state, with an instance-scoped identity as the only fallback.
4. Medium, `ScrollView` default `keyboardShouldPersistTaps`: accepted (verified: `sidebar-view.tsx` renders a bare `<ScrollView>`). Section 2.1 sets `"handled"`; manual test 27 checks one-tap clear and focus.
5. Medium, empty-state precedence: accepted. `emptyKind` defined in 2.5, with test 19b covering initial, live-emptied and zero-match cases.
6. Medium, `accessibilityLiveRegion` is Android-only: accepted. Per-platform announcement plan in section 5; test 25 covers VoiceOver, TalkBack and desktop; an honest known-gap fallback if the SDK offers nothing.
7. Medium, `Active` badge derived from filtered items: accepted. Decision: project-wide activity (2.3); the view computes it from the unfiltered group. Test coverage by the manual pass plus a pure check that activity uses unfiltered items.
8. Medium, degraded Recent settings with an active query: accepted. Existing fallback to `DEFAULT_RECENT_LIMIT` is kept, made visible with a muted note, recovery is automatic; `recentLimit` test 19c.
9. Medium, counting `activeState.save(` does not prove header taps do not persist: accepted. Replaced by the pure `nextCollapse` decision and its tests (test 18).
10. Medium, tests supply a pre-correct keep set: accepted. `keepSet`, `workspaceMatches` and `composeList` are production exports and tests 9, 10 and 13 call them, including a mixed-profile project whose only match is in the other profile (2.3).
11. Low, needle passed to copy helpers: accepted. Display text and needle are separate values (2.2); test 14 covers mixed case and Unicode truncation.
12. Low, `where: () => false` is not free: accepted (verified in SDK `query.js`: `snapshots.filter` calls the predicate per item). Claim corrected in section 3; responsiveness test 21b added with a cheaper fallback.

Considered and rejected: none; every finding was confirmed against the code or the SDK source.

### Code review of the branch (third pass)

1. High, a successful move left `confirmArchive` armed on a row that stays mounted (Pinned): accepted. `assign` now disarms it with the menu close; source test.
2. Medium, a failed Recent settings read never retried: accepted. The view reloads it every 5 seconds while its status is `error` (the host does not retry), the same pattern as the history reload; source test. `invalid` is not retried: it needs a reset, not a re-read, and the default limit note stays visible.
3. Medium, starting an operation cleared only that workspace's error: accepted, as section 4 says the next operation clears the error. `onStart` now resets to `NO_OPERATION_ERRORS`; dismiss still clears one.
4. Medium, the operation test used a single error string: accepted. The harness now uses the production map and the new test covers a failure on workspace A cleared by an operation on B. The "row came back" comment was dropped: no test renders rows, and the guard is view-level state.
5. Medium, the rendering test checked fragments only: accepted in part. There is no renderer in this repo's tests, so a source test pins the `filteredSections` derivation from `keep`; `filterSections` behaviour is covered by the pure tests.
6. Low, announcement not asserted: accepted; source test pins the iOS-only, 600 ms, cancelled `announceForAccessibility` call.

### Code review of the branch (fourth pass)

1. Medium, Recent retries were scheduled before the previous reload finished: accepted. The next attempt is now scheduled when `reload()` settles (`.then(again, again)`), so reloads never overlap or cancel each other; source test.
2. Medium, an armed archive survived a chip switch because the keyed row was reused: accepted. Rows are keyed by chip and workspace, so switching Recent and Pinned remounts them and drops menu and confirmation; source test. This is simpler than widening the reset token.
3. Medium, failures named workspaces only by label: accepted. The failure text uses `failureLabel(label, project)` ("main in Alto") and the dismiss button's label includes the message; tests for concurrent same-named failures and a source test.
4. Low, source tests did not pin typing or temporary expansion: accepted. Source test pins `onChangeText={changeText}`, `value={text}` and the `isOpen` expression.
5. Low, refused-operation test ran with an empty error map: accepted. New test keeps A's error while B is pending and a second request on B is refused.

### Code review of the branch (fifth pass)

1. High, tree rows kept an armed archive across chip switches: accepted. The key change only covered Recent and Pinned. `choose` now bumps `resetToken`, which every row and project header already listens to; the `${active}/` key prefix was removed as redundant. Source test covers the handler and both render paths.
2. Medium, an operation failure could sit above the viewport: accepted. The error block is the first child of the `ScrollView` and is sticky (`stickyHeaderIndices={[0]}`), so it stays in view at any scroll depth. Clearing errors when the next operation starts is unchanged (third pass, item 3). Source test pins the order.
3. Medium, the typing test survived disabling the filter: accepted. A source test now pins `needle = normalizeFilter(text)`, the query, `keep`, `filtering` and `empty` derivations. There is no renderer in this repo, so this remains a source-level check.
4. Low, `setTemporary` removal went unnoticed: accepted; the header test asserts it sits inside the temporary branch before the return.
5. Low, clear buttons and Escape untested: accepted in the same limited way; the test pins both buttons, Escape and the `clearFilter` body (empty text, refocus).

Codex review of the branch:

13. High, armed archive survives a deleted active profile: accepted. Verified: `resolveActive` falls back to All without a tap, so `choose` never ran and the row kept its confirmation. An effect on the resolved `active` now bumps the reset token; source test added (fails without it).
14. Medium, unbounded sticky error container: accepted. The error list sits in a `ScrollView` with `maxHeight: 160` and `nestedScrollEnabled`; source test added (fails without it).
15. Medium, tests do not prove `runOperation` uses the persistent ref: accepted as a test gap (production already passes `inFlight.current`). The test now asserts the ref declaration, `inFlight: inFlight.current` and no `inFlight: new Set`.
16. Low, footer live region and status role untested: accepted; test asserts both on the footer.

Codex review of the branch (second pass):

17. Medium, an archive that resolves with an error value was treated as success: accepted. The SDK can resolve `{ archivedAt: null, error }` instead of rejecting. The archive callback now passes the result through `throwOnArchiveError`, so `runGuarded` reports the error and the row keeps its confirmation armed. Unit test with a resolved failure (fails without it).
18. Medium, the nested error `ScrollView` swallowed the first tap with the filter keyboard open: accepted. It now sets `keyboardShouldPersistTaps="handled"`; source test (fails without it).
19. Low, guard-wiring and temporary-expansion tests matched loose text: accepted. The open/closed decision is the pure `isSectionOpen(filtering, saved, temporary, key)`, tested on real inputs, and the source test requires the view to call it and not read `collapsed.has(`. The guard test requires both rows to pass the exact `runOperation` wrapper as `onRun` and no other `onRun=`.
