# Profile import and export: spec

Status: design only. No product code yet. Requires Paseo 0.17.4 or later, like the rest of the plugin.

## 1. Problem

Profiles (name, icon, order, environment variables) live in the host-scoped `profiles` settings document (`shared/profiles.ts`, `profilesSettings`, scope `host`, version 1). Moving to another daemon host, or recovering after the settings were reset ("Reset to defaults" on the Profiles screen), means retyping every profile and its environment. There is no way to back them up.

Goal: an Export action that produces a JSON document of the profiles, and an Import action that validates a pasted document and applies it as merge or replace. Environment values are unencrypted secrets, so export leaves them out unless the user chooses otherwise.

## 2. Recommendations in one place

1. Transport is copy and paste of JSON text. Export shows the text in a read-only field and offers a Copy button (the SDK's `copyText`). Import is a multiline field the user pastes into. No file download, no file picker, no network.
2. All logic is a pure module `shared/profile-io.ts` (no client imports), tested in `tests/profile-io.test.ts`. The screen only renders and calls it.
3. Environment is excluded by default. The choice is made on screen with a switch that starts off every time the card opens; the choice is never stored.
4. Import validates with `ProfileSchema` plus the same id rules, plus a few import-only structural checks. It is all-or-nothing: the result is computed in memory and written with one `state.save(...)` call against the revision the screen holds, so nothing partial can be stored.
5. Merge is the default mode. Replace, and any apply (Merge or Replace) that would overwrite or delete existing environment values, needs a second confirmation that names the affected profiles. Neither touches workspace labels or device settings; the preview warns when an imported id is still carried by workspaces.
6. All draft state of the card (pasted text, mode, check result, pending confirmation, export text) is held above the status early-returns of `ManageScreen`, so a reload that passes through `loading` or `error` does not lose it.
7. Environment values that the existing editor cannot represent losslessly (line breaks, leading or trailing spaces) are rejected on import and on export, so import followed by an unrelated edit and save never changes a value.
8. No new settings document, no new server code, no schema change, no version bump of the `profiles` document. (`server/profiles.ts` gets tests only.)

## 3. Where the state lives (host vs device)

| State | Scope | Notes |
| --- | --- | --- |
| The profiles themselves | host (`profilesSettings`, existing) | Import changes exactly this document and nothing else. |
| Export options (include environment) | none: screen state, this device, this visit | Not persisted. Always starts off. Persisting it would make a secret-leaking choice sticky. |
| Export text, pasted import text, merge/replace choice, check result, pending confirmation | none: screen state, this device, this visit | Held by one state object created in `ManageScreen` above its `loading` and `error` early returns (those returns unmount every child, so state inside the card would be lost on any `reload()` that passes through those states). Cleared on leaving the screen. Import text is cleared after a successful apply because it can hold env values. |
| `active`, `recent`, `workspace-history` (device documents) | device, untouched | Not exported, not imported: they describe one device, not the host. Import never writes them, including for the device doing the import and including other devices that were viewing a removed profile. Effect of removal: `resolveActive` only falls back to All for display; the stored `active` value stays, so if the profile is later restored (by another import or by hand) that device returns to its old view, and new-workspace seeding (`client/new-workspace.tsx`) uses the restored id again. This is documented in the Replace confirmation (5.3) and is deliberate: rewriting device documents from a host action is not possible from one client. |
| Workspace `profile:<id>` labels | on the workspaces, untouched | Import never adds, removes or rewrites labels (see 6.4). |

The exported document therefore carries host-scoped data only.

## 4. Document format

```json
{
  "format": "paseo-multi-profile/profiles",
  "version": 1,
  "includesEnv": false,
  "profiles": [
    { "id": "home", "name": "Home", "icon": "House" },
    { "id": "work", "name": "Work", "icon": "Briefcase" }
  ]
}
```

With environment included, each profile also has `"env": { "KEY": "value" }` and `"envProviders": ["claude"]`.

Rules:

- `format` must equal the string above. `version` must be the integer 1. `includesEnv` is required and boolean.
- Output is `JSON.stringify(doc, null, 2)`, profiles in stored order. There is no timestamp, so the same profiles give the same text.
- When `includesEnv` is false, `env` and `envProviders` are omitted from every profile entry. When true, both are present on every entry (empty object and empty array when unset). `envProviders` is omitted with `env` because a provider filter without variables means nothing.
- Per-profile fields are produced by taking the parsed `Profile` and dropping only `env` and `envProviders` when excluded. Any field a later release adds to `ProfileSchema` (the agent-defaults feature is expected to) is therefore exported and imported automatically, with no change to this module.
- Consistency check on import, made on the raw parsed entries before `ProfileSchema` (whose defaults would otherwise fill the missing keys and hide the omission): if `includesEnv` is false and any entry has an `env` or `envProviders` key, or `includesEnv` is true and any entry lacks `env` or lacks `envProviders` (either one), the document is rejected (message in 7). An edited export that keeps `env` but drops `envProviders` therefore cannot silently turn a Claude-only key into one injected into every provider. `hasEnv` for the apply step is true exactly when both keys were present.
- Unknown top-level keys are ignored. Unknown keys inside a profile are dropped by `ProfileSchema` (zod default strip), exactly as stored settings behave.
- Export applies the import rules (section 6, stage 5) to the stored profiles first. Stored data can violate them (duplicate ids, whitespace-only names, env keys outside the pattern, duplicate or blank providers, env values with line breaks or edge spaces, more than 200 profiles) because the stored schema is looser. If any violation is found, `buildExport` returns no text and the card shows `Some stored profiles cannot be exported as they are: {list}. Edit them and try again.` with at most five `Profile {i} ({name}): {reason}` lines, so every export that is produced is accepted by import (no silent dedup on re-import). Only the violating parts that matter to the user are named, never env values.

## 5. User-visible behaviour

### 5.1 Placement

A new card titled "Back up and move profiles" on the Profiles screen (`client/manage.tsx`), below the "Add profile" card and above "Assign workspaces". The component lives in a new file `client/profile-io.tsx` and receives `profiles`, the current `save` function, `theme` and `layout`. `manage.tsx` is already about 550 lines; the new UI must not be added inline.

Rejected: a separate screen or a sidebar item. It adds a navigation step on a phone for an action used rarely, and the card sits next to the data it affects.

The card has two parts, Export and Import, stacked vertically at every width (see 9).

### 5.2 Export

Copy (exact):

- Card title: `Back up and move profiles`
- Card help: `Copy your profiles as text, then paste it into Import on another host, or keep it as a backup.`
- Section heading: `Export`
- Switch label: `Include environment values`
- Switch off hint (default): `Off: names, icons and order only. API keys and other variables are not included.`
- Switch on warning (shown in the danger colour, role alert, replaces the hint): `On: the text will contain every environment value in plain text, including API keys. Anyone who sees it or finds it in a clipboard history can use them. Paste it only somewhere you trust.`
- Primary button: `Create export`
- After creation, summary line: `{n} profile(s) exported. Environment values: not included.` or `{n} profile(s) exported. Environment values: included for {k} of them.`
- Read-only field accessibility label: `Exported profiles`
- Buttons under the field: `Copy` and `Done`
- Copy success toast: `Copied.`; with environment included: `Copied, including environment values.`
- Copy failure message under the field: `Could not copy. Select the text above and copy it by hand.`
- Done: clears the text and the summary. Also clears automatically when the switch is toggled, so a stale export is never left on screen under the wrong setting, and when the profile list changes underneath it (the text no longer describes what is stored).
- Too large (output over 1,000,000 characters): `This export is too large to import again ({size} characters; the limit is 1,000,000). Turn off Include environment values or remove some profiles.` No text is shown. This keeps the round trip guaranteed: anything the app can export, the app can import.
- No profiles stored: the Create export button is disabled and the hint reads `There are no profiles to export.`

Behaviour: the export is built when Create export is pressed, not on every render, so a secret is not generated until the user asks. It uses the profiles the screen currently shows. Pressing Create export with the switch on does not ask again; the on-screen warning is the confirmation, because it is visible before and during the action.

The text is shown in a bounded, scrollable block (`maxHeight` 240, `nestedScrollEnabled`) of selectable `Text`, not an `editable={false}` `TextInput`: in React Native 0.81.5 a non-editable `TextInput` is disabled on Android and cannot be selected there, which would defeat the manual-copy fallback. The Copy and Done buttons sit above the block, so they stay reachable for a huge export. The `Copy` handler catches a rejection of `copyText` and shows the failure message. Real phone behaviour (selection on Android and iOS, scroll of a very large export) is checked in the manual probe (section 13).

### 5.3 Import

Copy (exact):

- Section heading: `Import`
- Help: `Paste text exported from this plugin. Nothing is changed until you choose Apply.`
- Field accessibility label: `Profiles to import`; placeholder: `Paste exported profiles here`
- Mode choice, two buttons with selected state: `Merge` (selected by default) and `Replace`
- Merge help: `Merge: profiles with a matching id are updated, new ones are added at the end, and the rest are kept.`
- Replace help: `Replace: your profiles become exactly the ones in the text. Profiles not in it are removed.`
- Check button: `Check`. Disabled while the field is empty or whitespace only.
- Apply button: `Apply merge` or `Apply replace`. Disabled until the last Check succeeded for the current text. Editing the text, or changing mode, clears the Check result (a mode change keeps it, see below).

Flow:

1. User pastes and presses Check. The text is parsed and validated (section 6). Errors stop here, with the messages in section 7. Nothing is written.
2. On success the card shows a preview computed against the live profiles, recomputed on every render so it matches what Apply would write against the revision the screen holds:
   - Merge: `Will add {a}, update {u}, leave {s} unchanged and keep {k} other profile(s).`
   - Replace: `Will add {a}, update {u}, leave {s} unchanged and remove {r} profile(s): {names}.` Names listed are the removed profiles' names, at most five, then `and {n} more`.
   - Environment line, always shown. Env-free text: `This text does not include environment values. Profiles that stay keep their environment values.` and, when Replace removes any profile that has variables: `Replace deletes the environment values of {n} removed profile(s): {names}. They cannot be recovered from this app.` Text with env: `This text includes environment values. They replace the environment of {e} profile(s) here and are stored unencrypted on the host.`, where {e} counts only stored profiles whose environment or provider list the text would change; when it is 0 the line says `They change the environment of no profile here` instead.
   - Destructive environment changes, computed by `planImport` as `envChanges` (per profile id and name: `removed` for a removed profile whose stored `env` is non-empty, `replaced` for a matched profile whose document env differs from a non-empty stored env, `cleared` when the document env is empty and the stored one is not). When any exist the preview adds `Existing environment values will be overwritten or deleted for: {names} (at most five, then and {n} more).` and Apply needs the second confirmation (step 4) in Merge as well as Replace. Merging an env-inclusive backup whose `work` profile has `env: {}` therefore names Work and asks first; it is never silent.
   - Label warning (only when the plan adds a profile id that is not in the stored list and the live workspace labels contain `profile:<id>`): `Workspaces still carry the label of {names}. Importing them puts those workspaces back in the profile, and agents opened there may start using its environment.` The screen supplies the set of ids in use from a `useWorkspaces` query limited to workspaces of the current host (`where: onHost(host.id)`, then `profileIdsInUse`), so a `profile:<id>` label on another connected host does not trigger the warning; `uniqueProfileId` keeps using the unscoped label groups; `planImport` takes that set as an argument and returns `labelRevivals`. When any revival exists Apply needs the second confirmation too.
   - If nothing would change: `Nothing to change. These profiles are already here.` and Apply stays disabled.
3. Changing between Merge and Replace re-renders the preview; the Check result stays valid because validation does not depend on the mode.
4. Apply merge with no destructive environment change and no label revival saves immediately. Apply replace, and any apply with `envChanges` or `labelRevivals`, first changes the button area to a confirmation text and buttons `Apply now` (Replace: `Replace now`) and `Cancel`. This mirrors the existing two-tap archive confirmation. The text states only what is true:
   - Replace: `Replace {n} profile(s) with {m} from the text? Workspaces keep their labels. A workspace in a removed profile appears under another profile it also carries, or under Unassigned, and returns to the profile if you add it back. Devices that were viewing a removed profile show All until then and go back to that view when it is added again.`
   - Any destructive environment change adds the sentence from the preview naming the affected profiles; any label revival adds the label sentence.
   Any change to the profile list underneath cancels the pending confirmation and recomputes the preview. While an apply is in flight (`applying`, set synchronously through a ref so a double tap cannot submit twice) the import field is not editable and Check, mode, Apply and Cancel are disabled. If a profile editor is open on the screen, Apply is disabled with the hint `Finish or cancel editing a profile first.` (see 6.2).
5. On success: only if the field still holds exactly the submitted text it is cleared; the Check result is cleared either way. (Because the field is locked while applying, the text cannot differ in normal use; the comparison is the guard that a later change to editing rules cannot lose a newer paste.) The card shows `Imported: {a} added, {u} updated, {r} removed.` (merge shows removed as 0 and the clause is dropped). A toast `Profiles imported.` is also shown. On iOS, where `accessibilityLiveRegion` does nothing, the result and errors are also announced with the SDK-free React Native `AccessibilityInfo.announceForAccessibility`.

If the document and the stored profiles differ only in order, Merge keeps the stored order and counts the profile unchanged; Replace takes the document's order and counts it as `reordered {o}` in the preview and result (`Will add 0, update 0, reorder 2 ...`). That is the one case where Replace and Merge can differ with no add or remove.

### 5.4 Merge and replace semantics (exact)

Notation: `doc` is the validated imported list; `cur` is the stored list at the revision being saved against.

Per imported profile, match by `id` with `cur`.

- Match, `env` key present in the document: name, icon, env and envProviders are taken from the document (env replaced wholesale, not merged key by key; a variable absent from the document is removed, because the document describes the profile).
- Match, `env` key absent: name and icon (and any future non-env fields) are taken from the document; env and envProviders of the stored profile are kept.
- No match: the profile is added from the document; env and envProviders are empty when the key is absent.

Merge result: `cur` in its existing order, matched entries updated in place, then unmatched imported profiles appended in document order.

Replace result: exactly the document's order and entries, with the same per-profile rule above, including keeping env from a stored profile with the same id when the document has no env. Rationale: a password-less export followed by Replace must not wipe working API keys on the host that still has them; to remove a variable the user edits it, or imports a document that includes env.

"Unchanged" means `profilesEqual(updated, stored)` (the existing helper). "Updated" is a match that is not equal.

Why Merge is the default: it is non-destructive of profiles and idempotent (importing the same text twice changes nothing the second time). It is not non-destructive of environment values when the text carries env: a matched profile's env is replaced wholesale, so the preview and confirmation say so (5.3).

Retained versus removed in env-free Replace: "keep env for same-id profiles" applies only to ids that appear in the document. A stored profile whose id is not in the document is removed with its env; the preview and confirmation list those profiles by name when they hold variables.

## 6. Validation (shared/profile-io.ts)

One pure function, `parseProfileDocument(text: string): { ok: true; profiles: ImportedProfile[] } | { ok: false; errors: string[] }`, where `ImportedProfile` is a `Profile` plus `hasEnv: boolean` (whether the `env` key was present). Order of checks, stopping at the first failing stage:

1. Size: `text.length` over 1,000,000 characters is rejected before any parse. The limit is a named constant `PROFILE_IO_MAX_CHARS`.
2. `JSON.parse` inside try/catch. Any thrown error (syntax, or a runtime depth failure) becomes the "not valid JSON" message. The engine's own message is never shown.
3. Envelope: value is a non-array object; `format`, `version`, `includesEnv` as in section 4; `profiles` is an array with at least 1 and at most `PROFILE_IO_MAX_PROFILES` (200) entries. Every entry is a non-array object.
3b. Raw-entry checks, before any schema runs, using own-property checks (`Object.hasOwn`) on the parsed value: the `env` and `envProviders` presence rules of section 4, and every own key of a raw `env` object must match `^[A-Za-z_][A-Za-z0-9_]*$` (this rejects `__proto__`, `constructor` and `A=B` as keys; checking after zod would miss them because the parsed record can drop or rewrite such keys).
4. Each entry is run through `ProfileSchema.safeParse` (the same schema that validates the stored document, so the id pattern `^[a-z][a-z0-9_-]*$` and the non-empty name come from the one source). All entries are checked and the errors collected, not only the first.
5. Import-only checks, applied to the parsed entries:
   - `name` is trimmed; a name that is empty after trimming is rejected (the stored schema allows `"  "`; the editor and Add reject it, so import follows the editor).
   - Ids are unique inside the document (case-sensitive; the pattern is lowercase only).
   - Env keys match `^[A-Za-z_][A-Za-z0-9_]*$` (checked on the raw object in 3b; repeated here on the parsed result as a guard). The stored schema accepts any string key, but the editor could never create one, and an agent environment with a name like `A=B` is broken on launch.
   - Env values must survive the editor losslessly: `parseEnv(formatEnv(env))` must equal `env`. In practice a value containing `\n` or `\r`, or with leading or trailing whitespace, is rejected (`parseEnv` trims lines and splits on line breaks, so the editor would silently rewrite such a value the first time any field of that profile is edited and saved). A value may be empty. The rule is stated as the round trip, not as a character list, so it stays correct if the editor changes.
   - `envProviders` entries must be non-empty strings after trimming; they are trimmed and de-duplicated, as the editor does.
   - The `includesEnv` consistency rules from section 4.
6. After computing the merge or replace result against live profiles, the resulting list is re-validated with the stored document's schema (`profilesSettings.schema`, the same object the host uses) and must have at most 200 profiles, with unique ids. This is a guard, not an expectation: a merge of two valid lists into a list over the cap is reported as `too many profiles` rather than reaching the host.

`ProfileSchema` is not modified. The tighter env-key and name checks are import-only so existing stored data is never reinterpreted. Whether to also tighten `ProfileSchema` is an open question (section 12).

Atomicity: the only write is one `state.save({ profiles: result }, state.revision)`. A refused save (conflict or host-side invalid) writes nothing. There is no code path that writes some profiles and not others.

### 6.1 Concurrent edits

`state.save` is revision-guarded. If another client saved after this screen last read, the save returns false; the card calls `state.reload()` inside its own try/catch (as `save` in `manage.tsx` does today, but `reload` can also reject, which must not escape as an unhandled rejection; a failed reload adds `Could not reload the profiles either.` to the message), keeps the pasted text and the Check result invalid, and shows: `Import not confirmed. Profiles changed on another device or could not be saved, or the answer was lost. Your text is kept. Check the profile list, then press Check and try again if it is unchanged.` The preview is recomputed from the reloaded profiles, so the user sees the new counts before retrying.

### 6.2 An open profile editor

The profile editor is local state of `ManageScreen` (`editing`, `editName`, `envText`, `providers`, `editBase`). The existing guard in `commitEdit` cannot run when the edited row disappears (a Replace that removes the profile removes the row and its Save button), so the spec does not rely on it for this screen's own import. Instead: Apply is disabled while an editor is open (5.3 step 4), so a local import never races a local draft. A change arriving from another device keeps today's behaviour: a changed profile keeps the draft and shows "This profile changed on another device."; a removed one closes the editor with "This profile was removed on another device." (the existing reload path; unchanged and out of scope). Test 31 asserts the disabled Apply, and that opening an editor while a confirmation is pending cancels the confirmation.

### 6.3 `Reset to defaults`

An unreadable settings document shows only the reset button today. Import and Export are not shown in that state, because there is no revision to save against. After the reset the card appears and the user can import.

### 6.4 Workspace labels

The sidebar and the agent hook read `profile:<id>` labels and look the id up in the stored list; a label of an unknown profile is ignored (`profileOfKnown`). So:

- Replace that removes a profile leaves its labels on workspaces. Those workspaces appear under another profile they also carry, or under Unassigned (`projectSections` counts only labels of known profiles). Importing a document later that contains the same id re-attaches them. This is intentional and is stated in the Replace confirmation with exactly that wording.
- Reviving a stale label is a real effect, not just cosmetic: the `agent.open.before` hook uses the first `profile:<id>` label whose profile exists (`server/profiles.ts`), so importing an id left behind by a failed removal can make a workspace with labels `[profile:work, profile:home]` start receiving Work's imported env. The label warning and confirmation in 5.3 cover it. The spec adds tests of that hook with a mocked server context (test 39); no server code changes.
- Export refuses a stored name with leading or trailing space ("the name starts or ends with a space"), as it refuses padded provider names, because import trims names and the exported text would not equal what is stored. Import still accepts and trims a padded name.
- Import does not call `setLabel`. This differs from the Remove action, which clears labels. Remove is an explicit deletion of one profile; Replace is a bulk restore where the ids usually come from another host whose workspaces carry different labels. Clearing labels on a bulk operation would need many writes that cannot be made atomic with the settings write, and a partial failure would break the "never partially apply" rule.
- Import deliberately accepts ids that workspaces still carry (the Add action refuses to re-adopt such ids with `uniqueProfileId`). A document's ids are the user's explicit intent, not a derived slug; the warning above makes the consequence visible before Apply.
- Device settings (`active` and the rest) are never written; see section 3 for what that means after removal and restoration.

### 6.5 Known limits

- The removal counter (`removals`) is state local to the Profiles screen. If the screen is left while a removal is still clearing labels and then reopened, the counter starts at zero, so restoring a profile (Import) right after leaving a pending removal can race the label cleanup, which may then clear labels of the restored profile. Accepted and not fixed: a cross-screen counter needs state outside the screen.
- The clipboard queue is owned by the screen (not the card), so copies stay in order when the card unmounts during a settings error; it does not survive leaving the screen.

## 7. Error and message copy (exact)

Messages that stop the import (shown under the Check button in the danger colour with `accessibilityRole="alert"`; at most 5 shown, then `…and {n} more problem(s).`). None of them contain env values or env keys from the document.

- Empty field: Check is disabled; no message.
- Too large: `That text is too large to import ({size} characters; the limit is 1,000,000).`
- Not JSON: `That is not valid JSON. Paste the whole text from Export, from the first { to the last }.`
- Wrong shape: `That is not a profiles export from this plugin.`
- Newer version: `This export was made by a newer version of the plugin (format version {v}). Update the plugin and try again.`
- Version not 1 and not a number above 1: `Unsupported export version.`
- No profiles: `The text contains no profiles.`
- Too many: `The text contains {n} profiles; the limit is 200.`
- Entry invalid, one line per problem: `Profile {i}: {reason}` where `{i}` is the 1-based position and reasons are:
  - id: `the id "{id}" is not allowed. Ids start with a lowercase letter and then use only lowercase letters, digits, - and _.` (the id is shown truncated to 40 characters, with control characters removed)
  - name: `the name is empty.`
  - other schema failure: `{field} is not valid.` where `{field}` is the schema path (`icon`, `env`, `envProviders`).
- Duplicate id: `Profile {i}: the id "{id}" is already used by profile {j}.`
- Bad env key: `Profile {i}: an environment variable name is not valid. Names use letters, digits and _, and do not start with a digit.`
- Env value not editable losslessly: `Profile {i}: an environment value has a line break or starts or ends with a space, which this app cannot keep. Remove it from the text and set the variable on the Profiles screen.`
- Export refused: the message in section 4 (stored profiles that break the import rules).
- Include flag contradiction: `The text says environment values are {included|not included} but the profiles do not match. It may have been edited by hand.`
- Result too large: `Merging would give {n} profiles; the limit is 200.`
- Save refused: the message in 6.1.
- Save threw: `Not imported. {message}`. Nothing was changed. (`state.save` is documented never to throw, so this path covers an unexpected failure in the card's own code only; refused saves and failed reloads are covered by the 6.1 path.)

Profile names echoed in the preview (removed names) are plain `Text`; no markup is interpreted.

## 8. Edge cases

- Same text pasted twice: second Check/Apply shows `Nothing to change` and Apply is disabled.
- Pasted text with a BOM, leading or trailing whitespace, or Windows line endings: BOM and whitespace are trimmed before parsing. Smart quotes introduced by a messaging app are not repaired; they produce the "not valid JSON" message.
- Pasted into the Import field from the wrong place (a JSON array of profiles, no envelope): `That is not a profiles export from this plugin.` Accepting a bare array was rejected (see 11).
- Export with the host holding more than 200 profiles (only possible by editing the document elsewhere): the export is refused by the size rule if too large, or by an explicit `You have {n} profiles; export and import support up to 200.`
- A profile with a very long name or many env vars: allowed; only the total character cap applies, so anything the editor can store round-trips until the cap.
- Icon names the host does not know: accepted as strings (as stored settings do); the host renders nothing for an unusable icon.
- Two clients importing at once: the loser gets the 6.1 message; the winner's data is intact.
- Import while the settings are loading: the card renders nothing until `state.status === "ready"`, the same guard the screen already has.
- Prototype pollution through `__proto__` or `constructor` keys in the JSON: rejected for env keys on the raw object (3b); entries are rebuilt field by field from schema output, never spread from raw input; the module builds result objects from parsed values only, copying env entries one validated key at a time.
- Clipboard unavailable or denied: Copy shows the manual copy message; export itself still works.
- Reload passes through `loading` or `error` while text is pasted or a confirmation is pending: the state object is above the early returns, so the text, mode and Check result are kept; a pending confirmation is cancelled because the list changed.
- Environment included but no profile has any variables: the summary says `Environment values: included for 0 of them.` and the warning remains visible.
- Replace producing exactly the stored list: `Nothing to change.`
- Downgrade: a document produced by a plugin that has the future agent-defaults field imports into an older plugin with that field dropped by the schema strip. Acceptable, and the same behaviour stored settings have. Not announced on screen in v1.

## 9. Accessibility and phone layout

- Only SDK and React Native primitives: `View`, `Text`, `Pressable`, `ScrollView`, and the SDK's `TextInput`, `Switch`-style setting rows, `useToast`, `copyText`. The mobile safety audit in CI greps `client/` for the browser-global names and the HTML-style handler attribute names, and it matches inside comments. Comments and strings in the new file must avoid those literal tokens, and test 35 runs the same grep over the new file.
- Every button has `accessibilityRole="button"` and a label that says what it does, not "OK". Selected Merge/Replace use `accessibilityState={{ selected }}`; disabled buttons use `disabled` plus `accessibilityState={{ disabled: true }}` and reduced opacity.
- The environment switch has `accessibilityRole="switch"` and `accessibilityState={{ checked }}`, label `Include environment values`, and the off hint or on warning as its `accessibilityHint`. The warning is also visible text; it does not rely on colour alone (it begins with the word `On:`).
- Check result, import errors and the apply result use `accessibilityLiveRegion="polite"` (errors `assertive`, `accessibilityRole="alert"`) so a screen reader announces them without moving focus. `accessibilityLiveRegion` is an Android-only prop in React Native, so the same messages are also passed to `AccessibilityInfo.announceForAccessibility` for iOS VoiceOver. Focus is not moved on success. Both are verified on real devices in the manual probe.
- Touch targets at least 44 by 44 points for all new buttons (`minHeight: 44`), and the unreadable screen's Try again button has the same `minHeight: 44` as the others. The existing Edit/Remove links are smaller; they are not in scope.
- Layout is a single column at every width (`layout.compact` only changes padding, as elsewhere on the screen). The import field is full width with `minHeight` 160 and `maxHeight` 240 so a huge paste scrolls inside the field and the Check and Apply buttons stay on screen (the buttons sit above the field's overflow, never below an unbounded field); the export block uses the same `maxHeight`. The preview and error text wrap; nothing is truncated except the id and names noted above. No horizontal scrolling. `keyboardShouldPersistTaps="handled"` is already set on the screen's `ScrollView`, so Check and Apply respond on the first tap while the keyboard is open.
- Import and export fields set `autoCapitalize="none"`, `autoCorrect={false}`, `spellCheck={false}`, and no `maxLength` (a `maxLength` would silently cut a long paste; the explicit size check reports it instead). Monospace font for both fields. The export block's `Text` sets `selectable`.
- The two-step Replace confirmation is plain text and buttons, not a modal, so it works the same with a screen reader and with the soft keyboard.
- Colours come from `theme.colors` (`statusDanger`, `foregroundMuted`, `accent`); no new colour values.

## 10. Files touched when implemented

- New `shared/profile-io.ts`: constants, `buildExport`, `parseProfileDocument`, `planImport` (merge or replace against the live list, returning the result list and the counts), message helpers. No React, no SDK client imports.
- New `client/profile-io.tsx`: the card, plus `client/profile-io-state.ts`: a pure reducer and initial state for the card's draft state, called from `ManageScreen` above its early returns and passed down.
- `client/manage.tsx`: create the card state above the early returns, close an open editor / disable Apply while editing, pass the `profileIdsInUse` set, render the card; adapt `save` so the card can supply its own failure message (a callback parameter), or have the card call `state.save` and `state.reload` itself. Prefer passing a `saveProfiles(next): Promise<boolean>` that does the reload and returns the result without writing `addMessage`.
- New `tests/profile-io.test.ts` and `tests/profile-io-state.test.ts`; hook tests (test 39) in `tests/profile-hook.test.ts` with a mocked `PluginServerContext`; no change to `server/profiles.ts`.
- `README.md` and `OVERVIEW.md`: a short section on Export and Import, including the environment warning and "stored unencrypted" wording already used in OVERVIEW.
- `CHANGELOG.md`: only under `## [Unreleased]`: `Profiles screen: Export and Import for profiles. Export is text you copy and leaves environment values out unless you turn them on; Import checks the whole text first and applies it as Merge or Replace in one save, or not at all, and asks first when it would overwrite or delete environment values. Workspace labels and device settings are not changed.`
- No change to non-test files under `server/`, `paseo-plugin.json` (version fields), `package.json`, or release sections of the changelog.

## 11. Alternatives rejected

- **Download or share a file.** The client SDK has no save-file or share primitive (`PluginFile` is for file panels over files that already exist), and a file lands in places that outlive the action (downloads folders, sync clients). Copy and paste is the one portable path on web, desktop and phone, and `copyText` exists.
- **Read the clipboard directly for Import.** The SDK exports `copyText` but no read. A paste field is also what lets the user see what they are importing.
- **A server RPC that imports or exports.** It adds a second validation site and a larger trust surface; the client already holds the revision-guarded document and the host re-validates it with the schema on write.
- **Passphrase-encrypted export.** Correct crypto on every client target is not available through the SDK, and it would create a false sense of safety plus a recoverability problem. The explicit off-by-default switch is simpler and honest.
- **Env keys exported with blank values** (a template of what to fill). Blank values would wipe real values on import, and key names alone can reveal which services a user holds. Excluding env entirely means "absent" and is easy to reason about; absent env on import keeps what the host has.
- **Persisting the include-environment choice** (per device or per host). A sticky "on" would leak secrets on the next export; the default must be safe every time.
- **Merge key-by-key for env.** Surprising and impossible to remove a variable via import. Wholesale replacement of env when the document carries env is predictable.
- **Skip existing ids on Merge (add only).** It cannot restore a changed profile and it is not what "merge" suggests; the preview with counts already shows exactly what changes.
- **Replace wipes env when the document has none.** One careless password-less import would delete working API keys. Rejected in favour of keeping env for same-id profiles (stated in the preview).
- **Clear labels on Replace.** Needs many workspace writes that cannot be atomic with the settings write; a partial failure would violate "never partially apply".
- **Accept a bare array or non-envelope JSON.** A `format` and `version` envelope gives a clear error for wrong or newer documents and room for later versions.
- **Live validation on every keystroke.** Wasted work on a phone with large pastes and flickering errors for half-pasted text. Validate on Check.
- **Change `ProfileSchema` to enforce the env key and name rules.** Would reinterpret data already stored. Import-only for now.

## 12. Out of scope

- Exporting or importing `active`, `recent`, `workspace-history`, workspace assignments, pins, or any device setting.
- Per-profile or selective export or import (choose which profiles); the user edits the text if they want a subset.
- Files, QR codes, URLs, sharing sheets, cloud sync, scheduled backups, automatic backup before Replace (the Copy button is the manual way; consider a hint line later).
- Encryption of exports or of stored env.
- Migrating older export versions (only version 1 exists).
- Changing the `profiles` settings schema or version.
- Clearing or setting workspace labels from Import.
- Import from the CLI or an RPC.
- Announcing dropped unknown fields on import.

## 13. Test plan

Unit tests in `tests/profile-io.test.ts` (vitest, pure functions only) unless noted. Each line names the behaviour it protects.

Export
1. `buildExport` with env excluded has no `env` or `envProviders` key on any profile (secrets are not leaked by default).
2. `buildExport` with env included has `env` and `envProviders` on every profile, including empty ones (a complete round trip).
3. Output is stable: the same profiles give identical text, and order is the stored order (reliable backups, predictable diffs).
4. A field added to `ProfileSchema` later is exported without code changes (no silent loss when agent-defaults lands); use a profile object with an extra schema-known key via a test schema extension or `profilesEqual` on a parsed value.
5. Export over the character cap returns the too-large result and no text (guarantees every export can be imported).
6. Zero profiles gives the no-profiles result, not an empty document.
6b. Stored fixtures that break import rules (duplicate ids, whitespace-only name, env key `A=B`, duplicate providers, blank provider, env value with a line break, over 200 profiles) make `buildExport` refuse with the named reasons and no text; every non-refused export satisfies `parseProfileDocument(buildExport(p)).ok` for generated stored lists.

Parse and validate
7. Round trip: `parseProfileDocument(buildExport(p, false))` equals `p` with env fields empty, for the default profiles.
8. Round trip with env included reproduces env and envProviders exactly, including values with `=`, spaces, quotes and unicode.
9. Not JSON returns the not-valid-JSON message and no engine text.
10. JSON that is an array, a string, `null` or a number returns the wrong-shape message.
11. Wrong `format`, missing `version`, `version: 0`, `version: 1.5`, `version: "1"` are each rejected.
12. `version: 2` returns the newer-version message with the number.
13. Input over the size limit is rejected before parsing (use a string whose parse would throw to prove it is not parsed; also protects phones from huge pastes).
14. Empty `profiles` array and more than 200 entries are rejected.
15. An id that breaks the stored pattern (`Work`, `1abc`, `a b`, empty, `-x`) is rejected with the id message, through `ProfileSchema` (same validation as stored settings); a valid id `a_b-1` is accepted. A test also asserts the module imports the same `ProfileSchema` object (id rules not duplicated).
16. Empty and whitespace-only names rejected; surrounding whitespace is trimmed on accept.
17. Duplicate ids inside the document rejected with both positions named.
18. Bad env key (`1A`, `A B`, `A=B`, empty, `__proto__`, `constructor`) rejected. The `__proto__` case is fed as raw text through `JSON.parse` so it is an own key, and the test proves the raw-object check (3b) fires before zod; valid keys accepted; the message contains no env key or value from the input (secrets not echoed).
19. `includesEnv: false` with an `env` key or with an `envProviders` key, and `includesEnv: true` with `env` but no `envProviders`, with `envProviders` but no `env`, or with neither, are each rejected (the Claude-only key cannot become all-provider by omission).
19b. Env values with `\n`, `\r`, leading or trailing spaces are rejected; for every accepted document, `parseEnv(formatEnv(env))` equals `env` (property-style set including `=`, `#`, quotes, unicode, empty values). Test: import, then simulate an unrelated edit (`name` change through the editor's save mapping) and assert env is byte-identical.
20. Multiple invalid entries report all of them, capped at 5 lines plus the "and n more" line (clear messages, bounded output).
21. A hand-built `{"__proto__": {...}}` document or entry does not pollute `Object.prototype` and does not change results (prototype safety).
22. BOM, surrounding whitespace and CRLF are accepted; smart quotes give the not-valid-JSON message.

Planning merge and replace (`planImport`)
23. Merge keeps stored order, updates matches in place and appends new profiles in document order.
24. Merge with an env-less document keeps the stored env and envProviders of matched profiles; new profiles get empty env.
25. Merge with an env-carrying document replaces env wholesale for matched profiles (a variable missing from the document is removed).
26. Replace gives exactly the document's order and drops profiles not in the document, and reports their names.
27. Replace with an env-less document keeps env for same-id profiles and gives empty env to new ones (no accidental secret wipe).
28. Counts: added, updated, unchanged, removed, reordered are right for a mix; importing the same document twice gives all-unchanged and "nothing to change" (idempotence).
28b. `envChanges`: Merge of an env-inclusive document whose `work` has `env: {}` over a stored Work with variables reports `cleared` for Work (and the confirmation is required); Replace of Home+Work with an env-free Home-only document reports `removed` for Work with its variable count and never lists a profile that has no variables; env-free Merge reports none.
28c. `labelRevivals`: an added id present in the supplied in-use set is reported; an id already stored, or not in use, is not; Merge and Replace agree.
29. Merge that would push the list over 200 reports the result-too-large message and returns no list (never reaches the host).
30. The result of both modes always parses with `profilesSettings.schema` (what the host validates on write), for a property-style set of generated documents.

Screen behaviour. The SDK documents that `save` never throws and resolves false when refused, so the mocks follow that contract. If the SDK client cannot render under vitest (open question 3), tests 31 to 36 run on `client/profile-io-state.ts` (a pure reducer that carries every transition the card makes) plus an `ApplyController` function that takes injected `save`, `reload` and `now` and is what the card calls; the manual probe covers the rendering.
30b. State survives status transitions: a sequence `ready -> loading -> ready` and `ready -> error -> ready` applied to the state owner keeps pasted text, mode and Check result and cancels a pending confirmation (the card is not where the state lives). A source-level test asserts the state hook is called in `manage.tsx` before the first `state.status` early return.
31. Apply is disabled while a profile editor is open and the hint is shown; opening an editor cancels a pending confirmation; with no editor open, an apply that changes a profile, and one that removes a profile, both leave `editing` null (no orphaned draft).
32. A refused save (`save` resolves false) triggers `reload`, keeps the pasted text, clears the Check result and shows the 6.1 message; the stored profiles are unchanged. Separately, `reload` rejecting is caught and adds the could-not-reload sentence (no unhandled rejection).
33. A resolved-false save never shows success or clears text; an unexpected throw inside the card's own code shows `Not imported. {message}` and leaves the text in place.
33b. In-flight guard: a second Apply call while one is pending does not call `save` twice; text edits are ignored while applying; on success the text is cleared only if it equals the submitted text, otherwise kept (test with a forced differing value).
34. The include-environment switch starts off on every mount, toggling it clears any shown export, and the warning text is present exactly when it is on.
35. Replace needs the second confirmation; plain Merge does not; Merge with `envChanges` or `labelRevivals` does; a change of the profile list cancels the pending confirmation; the Replace confirmation wording matches 5.3 exactly and does not say removed-profile workspaces go to Unassigned unconditionally.
35b. Device settings: applying an import never calls save on `active`, `recent` or `workspace-history`. A pure test of `resolveActive` shows removal falls back to All and restoration returns the stored selection (documenting section 3).
36. After a successful apply the import field is cleared (no env values left on screen).
37. Mobile safety audit: running `grep -nE 'document\.|window\.|localStorage|navigator\.|className=|onClick=' client/profile-io.tsx` finds nothing (comments included). Covered by the existing CI step; add a vitest case that runs the same regex over every file in `client/` so `npm run check` catches it before CI.
38. `npm run check` passes (typecheck and all tests).
39. Agent hook (`tests/profile-hook.test.ts`, mocked `PluginServerContext`, real `registerProfiles`): launch in a workspace labelled `profile:home` after an env-free Merge of an existing id injects the preserved env and nothing else; with imported env it injects the imported env only for the `envProviders` listed and for no other provider; an imported profile with `envProviders: ["claude"]` is not injected into a non-claude launch; with labels `[profile:work, profile:home]` and Work absent from the stored list the hook uses Home, and after Work is imported the hook uses Work (label precedence); a workspace with only a stale label for an unknown id gets no env.

Manual probe before merge (recorded in the PR, not automatable), on a real Android phone and a real iPhone as well as web or desktop: export on one host with env included, paste on a phone client, Merge, confirm the env arrives and an agent opened in that profile receives it; repeat with env excluded and confirm that variables already stored for an existing id are kept and that an agent in that profile still receives those preserved variables (env-free Merge does not remove injection; it only avoids adding or changing any); a brand new profile from an env-free import injects nothing. Also: denied clipboard (revoke permission, confirm the manual-copy message and that the selectable export text can be long-pressed and copied on Android and iOS); a very large paste and a very large export scroll inside their bounded blocks with Check, Apply and Copy reachable above the soft keyboard; VoiceOver and TalkBack announce Check results, errors and the apply result without moving focus; a Replace confirmation read aloud matches the visible text.

## 14. Open questions

1. Should `ProfileSchema` itself gain the env key pattern and a trimmed-name rule so stored data and import agree? Recommended later; this spec keeps import stricter than storage to avoid reinterpreting stored data. Needs the owner's call.
2. Is `copyText` reliable on all Paseo client targets (phone, web, desktop)? The type says it rejects when unavailable; behaviour on each target is not verifiable from the repo, hence the read-only field fallback and the manual probe.
3. Can a render test run the SDK client hooks under vitest? No existing test renders client code (`tests/` has none for `client/manage.tsx`). If not, tests 31 to 36 become tests of extracted pure state helpers plus the manual probe.
4. Exact limit of the host for one settings document write is not documented in the SDK types. The 1,000,000 character and 200 profile caps are conservative choices; a probe against a live host should confirm a document of that size saves.
5. Whether `readOnly` or a selectable `Text` gives the best copy-by-hand behaviour per client target is decided on the device probe, not from the repo.
6. Whether the agent-defaults feature (in `docs/features/agent-defaults`) lands before or after this one affects only the expectation in test 4; the design carries any schema fields automatically. New fields that hold values the editor cannot round trip would need their own import rules.

## 15. Review log

Verified against the code before deciding: `ProfileSchema` defaults fill `env` and `envProviders` (`shared/profiles.ts`); `ManageScreen` returns early for `loading` and non-ready states, unmounting all children (`client/manage.tsx`); `state.save` never throws and resolves false (`contracts.d.ts`); the hook takes the first known label (`server/profiles.ts`); `resolveActive` is display-only and new-workspace seeding checks the stored `active` against current profiles; `parseEnv` trims and splits on line breaks. All twelve findings held up. No finding was rejected. None needed deferring beyond the noted real-device verification.

| # | Finding | Decision | Where in this spec |
| --- | --- | --- | --- |
| 1 | High: edited export with env but no envProviders passes via schema defaults | Accept. Raw presence check of both keys before the schema; test the omission. | 4, 6 (3b), test 19 |
| 2 | High: Merge of env-inclusive backup with `env: {}` silently deletes Work variables | Accept. `envChanges` computed per profile, named in the preview, second confirmation also for Merge. | 5.3, 5.4, test 28b, 35 |
| 3 | High: importing an id revives a stale `profile:` label and the hook may inject the imported env | Accept. `labelRevivals` warning plus confirmation, hook tests with label precedence. No server code change. | 5.3, 6.4, test 28c, 39 |
| 4 | High: env-free preview claims env is kept, but Replace removing Work deletes its credentials | Accept. Retained versus removed distinguished; credential loss named in preview and confirmation. | 5.3, 5.4, test 28b |
| 5 | High: env values with line breaks or edge spaces corrupted by editor round trip | Accept. Reject on import and export using the `parseEnv(formatEnv(x))` round-trip rule; test import then unrelated edit. | 4, 6, 7, test 19b |
| 6 | High: reload through loading/error unmounts the card and loses the draft | Accept. State owned above the early returns in `ManageScreen`; tested with status transitions and a source-order check. | 2, 3, 8, test 30b |
| 7 | Medium: pasting during a pending save loses the new text on success | Accept. Field and buttons locked while applying, double-submit blocked, clear only if text equals the submitted text. | 5.3, test 33b |
| 8 | Medium: stored data the importer rejects or dedups yields a bad export | Accept. Export validates against the import rules and refuses with named reasons; generated round-trip test. | 4, test 6b |
| 9 | Medium: Replace removing the edited profile removes Save so the conflict guard never runs | Accept. The earlier claim is withdrawn: Apply is disabled while an editor is open; remote-change behaviour stays as today. | 6.2, test 31 |
| 10 | Medium: wrong Unassigned wording; device settings reactivate on restoration | Accept. Wording corrected; device settings stay untouched by design and the restoration effect is documented and tested. | 3, 5.3, 6.4, test 35, 35b |
| 11 | Medium: non-editable TextInput not selectable on Android, live region Android-only, huge pastes | Accept. Selectable bounded `Text` for export, bounded fields, buttons above overflow, iOS announcement, real-device probe. | 5.2, 9, manual probe |
| 12 | Medium: tests miss reload failures, raw `__proto__` keys, hook behaviour; wrong probe expectation | Accept. Tests reworked to the never-throws contract, reload rejection, raw `__proto__`, and hook tests; probe corrected (preserved env is still injected). | 13 |

### Round 3 (Codex review of the branch)

All nine findings were checked against the code and held up; none was rejected.

| # | Finding | Decision | Evidence |
| --- | --- | --- | --- |
| 13 | High: a pending Replace confirmation survives a changed set of affected workspace labels | Accept. The answer is the plan's confirmation key (its text plus the revived label ids and env change ids), not a boolean; it shows and authorizes Apply only while it equals the current key, and is dropped when the key changes. | `confirmationKey`, `confirmationShown`, `confirmationSatisfied`; state tests |
| 14 | High: `Object.hasOwn` missing on some React Native JavaScriptCore | Accept. `Object.prototype.hasOwnProperty.call`. | Test deletes `Object.hasOwn` and parses; fails without the fix |
| 15 | Medium: Try again drops the reload rejection | Accept. `retryReload` returns a message shown on the unreadable screen; the draft is untouched. | `retryReload` test |
| 16 | Medium: quadratic provider broadening check | Accept. A `Set`. | 30000 providers: 649 ms before, under 150 ms after |
| 17 | Medium: newline join hides `["a\nb"]` becoming `["a","b"]` | Accept. Element-wise comparison, and a provider name with a line break is rejected on import and export. | planning and parse tests |
| 18 | Medium: announcements depend on the message string and the card unmounts | Accept. Completed actions set `announcement {seq, text}` in the reducer; the screen, which stays mounted, announces it. This drops `announcementFor` and the card's effect. Android keeps relying on the live regions of the mounted card, so a refusal that unmounts the card is not announced there (accepted limit; the unreadable screen shows the message as an alert). | reducer test: same text twice gives two seqs |
| 19 | Low: a failed export's message survives a list change | Accept. Cleared independently of the export text. | reducer test |
| 20 | Low: source-fragment tests for confirmation | Accept. The decisions are functions with transition tests; the source test now checks only wiring. | `confirmationSatisfied` tests |
| 21 | Low: unchanged test does not assert counts | Accept. Asserts added, updated and unchanged counts plus a differing control. | planImport test |

### Round 4 (Codex review of the branch)

All five findings were checked against the code and held up; none was rejected.

| # | Finding | Decision | Evidence |
| --- | --- | --- | --- |
| 22 | High: 130,000 non-string `envProviders` entries make Zod build one issue each | Accept. A raw check of `env` values and `envProviders` entries runs before the schema, so one short error replaces the issue list. | Test spies on `ProfileSchema.safeParse`; fails without the fix |
| 23 | Medium: `reload()` resolves on a network failure, so the reload-failure message and the Try again message were missing | Accept. The message is derived from the settings status (`error`), not from a rejection. `retryReload` and `reloadError` are deleted. | `unavailableNotes` status test |
| 24 | Medium: a NUL in an env value passes the editor round trip | Accept. NUL joins the line-break rule on import and export. | Parse and export tests with `\u0000` |
| 25 | Medium: a repeated Check with identical text gives screen readers nothing new | Accept. Live-region children are keyed by the announcement counter, so each Check renders fresh nodes. | Source wiring test (the reducer already incremented the counter) |
| 26 | Low: the environment-warning test could match unrelated text | Accept. The regex is anchored to the on-state alert's opening text. | Source test |

### Round 5 (Codex review of the branch)

All seven findings were checked against the code and held up; none was rejected. Each test below was run against a scratch copy with the fix reverted and failed there.

| # | Finding | Decision | Evidence |
| --- | --- | --- | --- |
| 27 | High: a confirmation is not bound to the settings revision, so it can authorize credentials the user never reviewed in the render before the effect cancels it | Accept. The key is `boundConfirmationKey(confirmationKey, revision)`; a new revision changes the key in the same render, so `confirmationShown` and `confirmationSatisfied` are false at once. | State test with the same plan key at two revisions |
| 28 | Medium: Import can race an unfinished Remove whose label cleanup then undoes restored assignments | Accept. The screen tracks `removing` for the whole remove, and `applyBlockReason` blocks Apply with a message until it ends. | Reducer-adjacent test and source wiring test |
| 29 | Medium: a repeated planning error is silent on Android | Accept. The plan error text is keyed by the announcement counter, which each Check increments. | Source wiring test (as for finding 25) |
| 30 | Medium: the label-revival warning promises the imported environment | Accept. The text now says agents "may start using its environment", because an import without env gives none and a workspace with two profile labels may resolve to another profile. | Text test |
| 31 | Low: the switch hint omits the clipboard and trusted-destination risk | Accept. The on-state hint carries both. | Source test |
| 32 | Low: the copy-failed message says "above" while the text is below | Accept. Says "below". | Source test |
| 33 | Low: no test widens a nonempty provider list | Accept. Test widens `["claude"]` to `["claude","codex"]` and expects one change. | Test fails with the broadening check removed |

### Round 6 (Codex review of the branch)

All seven findings were checked against the code and held up; none was rejected. Each test was run against a scratch copy with the fix reverted and failed there, except the confirmation-button wiring test, which pins existing wiring.

| # | Finding | Decision | Evidence |
| --- | --- | --- | --- |
| 34 | High: overlapping removals, the first to finish re-enables Import | Accept. `removals` is a counter; `removing` is true while any removal is outstanding. | Source wiring test |
| 35 | High: a false save does not prove nothing was stored (Paseo 0.17.4 turns any rejection, including a lost response, into false) | Accept. The host cannot tell the cases apart, so the message no longer says "Not imported": it says "Import not confirmed", names the lost-answer case and tells the user to check the list first. | Controller and reducer tests |
| 36 | Medium: overlapping clipboard writes can leave the older export on the clipboard | Accept. `CopyQueue` runs writes in order and reports only the latest one's result. | `CopyQueue` tests |
| 37 | Medium: a duplicate id bypasses message truncation | Accept. The id goes through `printable(id, 40)`. | 100,000-character duplicate id test |
| 38 | Medium: the unreadable screen does not scroll | Accept. It is a `ScrollView`. | Source wiring test |
| 39 | Low: the removal block reason is never shown | Accept. The card shows the block reason while editing or removing. | Source wiring test |
| 40 | Low: the confirmation test passes if the button's `onPress` is removed | Accept. Source test pins the Apply, confirm and Cancel button handlers. | Source test |

### Round 7 (Codex review of the branch)

Each test below was run against a scratch copy with the fix reverted and failed there, except the `onHost` and queue-lifetime tests, which pin the helper and the queue contract while the wiring is checked by the source test.

| # | Finding | Decision | Evidence |
| --- | --- | --- | --- |
| 41 | Medium: the label-revival check uses workspaces from every connected host | Accept. The ids in use come from workspaces of the current host only (`onHost(host.id)`). | `onHost` test and source wiring test |
| 42 | Medium: the clipboard queue is per card and the card unmounts on settings errors, so two copies can finish out of order | Accept. The queue is created by the screen and passed to the card. | Queue lifetime tests (shared queue keeps order; per-card queues do not) and source test |
| 43 | Low: export accepts a stored name like ' Work ' but import trims it | Accept. Export refuses a padded name with a clear message. | Export violation test and round-trip test |
| 44 | Low: Try again has no 44 point minimum | Accept. `minHeight: 44`. | Source test |
| 45 | Low: the clipboard wiring test matched only a source fragment | Accept. Replaced by tests that run the queue through a remount. | Queue lifetime tests |
| 46 | Low: the removal counter is local to the screen, so restoring right after leaving a pending removal can race | Documented, not fixed. Known limit in 6.5. | Spec only |
