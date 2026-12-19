import {
  type Profile,
  ProfileSchema,
  formatEnv,
  parseEnv,
  profilesEqual,
  profilesSettings,
} from "./profiles";

/**
 * Export and import of the profiles settings (host scope). Pure functions: no React, no SDK
 * client. The screen only renders what these return. Nothing here is persisted.
 */

export const PROFILE_IO_FORMAT = "paseo-multi-profile/profiles";
export const PROFILE_IO_VERSION = 1;
export const PROFILE_IO_MAX_CHARS = 1_000_000;
export const PROFILE_IO_MAX_PROFILES = 200;

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_LINES = 5;

const validEnvKey = (key: string): boolean => ENV_KEY.test(key) && !RESERVED_KEYS.has(key);

/** A validated profile from the text, plus whether the text carried its environment. */
export type ImportedProfile = Profile & { hasEnv: boolean };

export type ImportMode = "merge" | "replace";

export type ExportResult =
  | { ok: true; text: string; count: number; envCount: number }
  | { ok: false; reason: "empty" | "too-many" | "too-large" | "invalid"; message: string };

export type ParseResult = { ok: true; profiles: ImportedProfile[] } | { ok: false; errors: string[] };

export interface EnvChange {
  id: string;
  name: string;
  /**
   * removed: profile dropped by Replace. replaced: env differs. cleared: document env is empty.
   * broadened: env kept but its provider restriction is lifted or widened.
   */
  kind: "removed" | "replaced" | "cleared" | "broadened";
  /** Number of stored variables that would be lost or overwritten. */
  count: number;
}

export interface ImportPlan {
  ok: true;
  result: Profile[];
  added: number;
  updated: number;
  unchanged: number;
  removed: number;
  reordered: number;
  /** Merge only: stored profiles the text does not mention. */
  kept: number;
  removedNames: string[];
  envChanges: EnvChange[];
  labelRevivals: { id: string; name: string }[];
  /** Profiles in the text that carry their environment. */
  envProfiles: number;
  /** Stored profiles whose environment or provider restriction the text would change. */
  envReplaced: number;
  currentCount: number;
  documentCount: number;
  changed: boolean;
}

export type PlanResult = ImportPlan | { ok: false; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOwn = (value: object, key: string): boolean => Object.prototype.hasOwnProperty.call(value, key);

/** Id or name safe to echo: control characters removed, cut to `max` characters. */
function printable(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : "";
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function capped(lines: string[]): string[] {
  if (lines.length <= MAX_LINES) return lines;
  return [...lines.slice(0, MAX_LINES), `…and ${lines.length - MAX_LINES} more problem(s).`];
}

function formatNames(names: readonly string[]): string {
  const shown = names.slice(0, MAX_LINES).join(", ");
  return names.length > MAX_LINES ? `${shown} and ${names.length - MAX_LINES} more` : shown;
}

type Problem = "name" | "paddedName" | "envKey" | "envValue" | "providers";

/** The import-only rules, applied to one parsed profile. Never returns a key or a value. */
function profileProblems(profile: Profile, forExport: boolean): Problem[] {
  const problems: Problem[] = [];
  if (profile.name.trim() === "") problems.push("name");
  // Import trims names, so export refuses a padded one instead of changing it.
  else if (forExport && profile.name !== profile.name.trim()) problems.push("paddedName");
  const entries = Object.entries(profile.env);
  if (entries.some(([key]) => !validEnvKey(key))) problems.push("envKey");
  const back = parseEnv(formatEnv(profile.env));
  const lossy = entries.some(
    ([key, value]) => /[\r\n\0]/.test(value) || !hasOwn(back, key) || back[key] !== value,
  );
  if (lossy) problems.push("envValue");
  const trimmed = profile.envProviders.map((item) => item.trim());
  // Import trims and de-duplicates providers as the editor does; export refuses what it would change,
  // so a restriction like [" claude "] (which matches no launch) never turns into ["claude"].
  // A comma cannot survive the editor's comma-separated field, so it would change on a later edit.
  // A line break would be read as two providers by the stored list's line-based comparison and by the editor.
  if (
    trimmed.some((item) => item === "" || item.includes(",")) ||
    profile.envProviders.some((item) => /[\r\n]/.test(item)) ||
    (forExport &&
      (new Set(trimmed).size !== trimmed.length || profile.envProviders.some((item, i) => item !== trimmed[i])))
  ) {
    problems.push("providers");
  }
  return problems;
}

const IMPORT_REASON: Record<Problem, string> = {
  name: "the name is empty.",
  paddedName: "the name starts or ends with a space.",
  envKey:
    "an environment variable name is not valid. Names use letters, digits and _, and do not start with a digit.",
  envValue:
    "an environment value has a line break or a NUL character, or starts or ends with a space, which this app cannot keep. Remove it from the text and set the variable on the Profiles screen.",
  providers: "a provider name is blank or contains a comma or a line break.",
};

const EXPORT_REASON: Record<Problem, string> = {
  name: "the name is empty",
  paddedName: "the name starts or ends with a space",
  envKey: "an environment variable name is not valid",
  envValue: "an environment value has a line break, a NUL character or an edge space",
  providers: "the provider list has a blank, repeated, padded or comma entry",
};

const tooLargeText = (size: number) =>
  `That text is too large to import (${size} characters; the limit is 1,000,000).`;

export function buildExport(profiles: readonly Profile[], includeEnv: boolean): ExportResult {
  if (profiles.length === 0) {
    return { ok: false, reason: "empty", message: "There are no profiles to export." };
  }
  if (profiles.length > PROFILE_IO_MAX_PROFILES) {
    return {
      ok: false,
      reason: "too-many",
      message: `You have ${profiles.length} profiles; export and import support up to ${PROFILE_IO_MAX_PROFILES}.`,
    };
  }
  const lines: string[] = [];
  const firstSeen = new Map<string, number>();
  profiles.forEach((profile, index) => {
    const label = `Profile ${index + 1} (${printable(profile.name, 40)})`;
    const earlier = firstSeen.get(profile.id);
    if (earlier === undefined) firstSeen.set(profile.id, index + 1);
    else lines.push(`${label}: the id is used by profile ${earlier}.`);
    for (const problem of profileProblems(profile, true)) lines.push(`${label}: ${EXPORT_REASON[problem]}.`);
  });
  if (lines.length > 0) {
    const shown = lines.slice(0, MAX_LINES);
    if (lines.length > MAX_LINES) shown.push(`…and ${lines.length - MAX_LINES} more.`);
    return {
      ok: false,
      reason: "invalid",
      message: `Some stored profiles cannot be exported as they are:\n${shown.join("\n")}\nEdit them and try again.`,
    };
  }
  const entries = profiles.map((profile) => {
    const { env, envProviders, ...rest } = profile;
    return includeEnv ? { ...rest, env: { ...env }, envProviders: [...envProviders] } : rest;
  });
  const text = JSON.stringify(
    { format: PROFILE_IO_FORMAT, version: PROFILE_IO_VERSION, includesEnv: includeEnv, profiles: entries },
    null,
    2,
  );
  if (text.length > PROFILE_IO_MAX_CHARS) {
    return {
      ok: false,
      reason: "too-large",
      message: `This export is too large to import again (${text.length} characters; the limit is 1,000,000). Turn off Include environment values or remove some profiles.`,
    };
  }
  const envCount = includeEnv ? profiles.filter((profile) => Object.keys(profile.env).length > 0).length : 0;
  return { ok: true, text, count: profiles.length, envCount };
}

const fail = (...errors: string[]): ParseResult => ({ ok: false, errors });
const WRONG_SHAPE = "That is not a profiles export from this plugin.";

export function parseProfileDocument(text: string): ParseResult {
  if (text.length > PROFILE_IO_MAX_CHARS) return fail(tooLargeText(text.length));

  let value: unknown;
  try {
    value = JSON.parse(text.trim());
  } catch {
    return fail("That is not valid JSON. Paste the whole text from Export, from the first { to the last }.");
  }

  if (!isRecord(value) || value.format !== PROFILE_IO_FORMAT) return fail(WRONG_SHAPE);
  const version = value.version;
  if (typeof version !== "number") return fail(WRONG_SHAPE);
  if (version !== PROFILE_IO_VERSION) {
    return Number.isInteger(version) && version > PROFILE_IO_VERSION
      ? fail(
          `This export was made by a newer version of the plugin (format version ${version}). Update the plugin and try again.`,
        )
      : fail("Unsupported export version.");
  }
  const includesEnv = value.includesEnv;
  const raw = value.profiles;
  if (typeof includesEnv !== "boolean" || !Array.isArray(raw)) return fail(WRONG_SHAPE);
  if (raw.length === 0) return fail("The text contains no profiles.");
  if (raw.length > PROFILE_IO_MAX_PROFILES) {
    return fail(`The text contains ${raw.length} profiles; the limit is ${PROFILE_IO_MAX_PROFILES}.`);
  }
  if (!raw.every(isRecord)) return fail(WRONG_SHAPE);

  // Raw entries, before the schema fills defaults that would hide a missing key.
  const rawErrors: string[] = [];
  let contradiction = false;
  raw.forEach((entry, index) => {
    const hasEnv = hasOwn(entry, "env");
    const hasProviders = hasOwn(entry, "envProviders");
    if (includesEnv ? !(hasEnv && hasProviders) : hasEnv || hasProviders) contradiction = true;
    if (hasEnv && isRecord(entry.env) && Object.keys(entry.env).some((key) => !validEnvKey(key))) {
      rawErrors.push(`Profile ${index + 1}: ${IMPORT_REASON.envKey}`);
    }
    // Checked here so the schema never builds one issue per bad entry of a huge list.
    if (hasEnv && isRecord(entry.env) && Object.values(entry.env).some((item) => typeof item !== "string")) {
      rawErrors.push(`Profile ${index + 1}: env is not valid.`);
    }
    if (hasProviders && Array.isArray(entry.envProviders) && entry.envProviders.some((item) => typeof item !== "string")) {
      rawErrors.push(`Profile ${index + 1}: envProviders is not valid.`);
    }
  });
  if (contradiction) {
    return fail(
      `The text says environment values are ${includesEnv ? "included" : "not included"} but the profiles do not match. It may have been edited by hand.`,
    );
  }
  if (rawErrors.length > 0) return { ok: false, errors: capped(rawErrors) };

  const parsed: Profile[] = [];
  const schemaErrors: string[] = [];
  raw.forEach((entry, index) => {
    const result = ProfileSchema.safeParse(entry);
    if (result.success) {
      parsed.push(result.data);
      return;
    }
    const issue = result.error.issues[0];
    const field = String(issue?.path[0] ?? "profile");
    let reason: string;
    if (field === "id") {
      reason = `the id "${printable(entry.id, 40)}" is not allowed. Ids start with a lowercase letter and then use only lowercase letters, digits, - and _.`;
    } else if (field === "name" && issue?.code === "too_small") {
      reason = IMPORT_REASON.name;
    } else {
      reason = `${field} is not valid.`;
    }
    schemaErrors.push(`Profile ${index + 1}: ${reason}`);
  });
  if (schemaErrors.length > 0) return { ok: false, errors: capped(schemaErrors) };

  const errors: string[] = [];
  const firstSeen = new Map<string, number>();
  const profiles: ImportedProfile[] = parsed.map((profile, index) => {
    const position = index + 1;
    const earlier = firstSeen.get(profile.id);
    if (earlier === undefined) firstSeen.set(profile.id, position);
    else errors.push(`Profile ${position}: the id "${printable(profile.id, 40)}" is already used by profile ${earlier}.`);
    for (const problem of profileProblems(profile, false)) errors.push(`Profile ${position}: ${IMPORT_REASON[problem]}`);
    // Rebuilt from validated values only, one key at a time.
    const env: Record<string, string> = {};
    for (const [key, item] of Object.entries(profile.env)) env[key] = item;
    const providers = [...new Set(profile.envProviders.map((item) => item.trim()))];
    return { ...profile, name: profile.name.trim(), env, envProviders: providers, hasEnv: includesEnv };
  });
  if (errors.length > 0) return { ok: false, errors: capped(errors) };
  return { ok: true, profiles };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameEnv(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => hasOwn(b, key) && a[key] === b[key]);
}

/** True when `next` lets the environment reach a provider that `before` did not. [] means all. */
function broadensProviders(before: readonly string[], next: readonly string[]): boolean {
  if (before.length === 0) return false;
  if (next.length === 0) return true;
  const known = new Set(before);
  return next.some((item) => !known.has(item));
}

/** The profile the text describes, keeping a stored profile's environment when the text has none. */
function fromDocument(entry: ImportedProfile, stored: Profile | undefined): Profile {
  const { hasEnv, ...fields } = entry;
  if (hasEnv) return fields;
  return {
    ...fields,
    env: stored ? { ...stored.env } : {},
    envProviders: stored ? [...stored.envProviders] : [],
  };
}

/**
 * Computes what Apply would save, against the stored list `current`. `inUse` holds profile ids
 * that workspaces still carry as labels. Nothing is written here.
 */
export function planImport(
  current: readonly Profile[],
  document: readonly ImportedProfile[],
  mode: ImportMode,
  inUse: ReadonlySet<string>,
): PlanResult {
  const stored = new Map(current.map((profile) => [profile.id, profile]));
  if (stored.size !== current.length) {
    return {
      ok: false,
      message: "Two stored profiles share an id. Remove or fix one on this screen before importing.",
    };
  }
  const incoming = new Map<string, Profile>();
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  const envChanges: EnvChange[] = [];
  const labelRevivals: { id: string; name: string }[] = [];
  let envReplaced = 0;
  for (const entry of document) {
    const before = stored.get(entry.id);
    const next = fromDocument(entry, before);
    incoming.set(entry.id, next);
    if (!before) {
      added += 1;
      if (inUse.has(entry.id)) labelRevivals.push({ id: entry.id, name: next.name });
      continue;
    }
    if (profilesEqual(next, before)) unchanged += 1;
    else updated += 1;
    const had = Object.keys(before.env).length;
    if (
      entry.hasEnv &&
      (!sameEnv(next.env, before.env) || !sameList(next.envProviders, before.envProviders))
    ) {
      envReplaced += 1;
    }
    if (entry.hasEnv && had > 0) {
      // The stored name: the profile whose values are at risk, whatever the text calls it.
      if (!sameEnv(next.env, before.env)) {
        envChanges.push({
          id: entry.id,
          name: before.name,
          kind: Object.keys(next.env).length === 0 ? "cleared" : "replaced",
          count: had,
        });
      } else if (broadensProviders(before.envProviders, next.envProviders)) {
        envChanges.push({ id: entry.id, name: before.name, kind: "broadened", count: had });
      }
    }
  }

  let result: Profile[];
  let removedProfiles: Profile[] = [];
  if (mode === "merge") {
    result = [
      ...current.map((profile) => incoming.get(profile.id) ?? profile),
      ...document.filter((entry) => !stored.has(entry.id)).map((entry) => incoming.get(entry.id)!),
    ];
  } else {
    result = document.map((entry) => incoming.get(entry.id)!);
    removedProfiles = current.filter((profile) => !incoming.has(profile.id));
    for (const profile of removedProfiles) {
      const count = Object.keys(profile.env).length;
      if (count > 0) envChanges.push({ id: profile.id, name: profile.name, kind: "removed", count });
    }
  }

  if (result.length > PROFILE_IO_MAX_PROFILES) {
    return {
      ok: false,
      message: `Merging would give ${result.length} profiles; the limit is ${PROFILE_IO_MAX_PROFILES}.`,
    };
  }
  if (new Set(result.map((profile) => profile.id)).size !== result.length) {
    return { ok: false, message: "These profiles cannot be saved: two share an id." };
  }
  if (!profilesSettings.schema.safeParse({ profiles: result }).success) {
    return { ok: false, message: "These profiles cannot be saved." };
  }

  let reordered = 0;
  if (mode === "replace") {
    const before = current.filter((profile) => incoming.has(profile.id)).map((profile) => profile.id);
    const after = result.filter((profile) => stored.has(profile.id)).map((profile) => profile.id);
    reordered = after.filter((id, index) => id !== before[index]).length;
  }
  const kept = mode === "merge" ? current.filter((profile) => !incoming.has(profile.id)).length : 0;
  return {
    ok: true,
    result,
    added,
    updated,
    unchanged,
    removed: removedProfiles.length,
    reordered,
    kept,
    removedNames: removedProfiles.map((profile) => profile.name),
    envChanges,
    labelRevivals,
    envProfiles: document.filter((entry) => entry.hasEnv).length,
    envReplaced,
    currentCount: current.length,
    documentCount: document.length,
    changed: added + updated + removedProfiles.length + reordered > 0,
  };
}

/** The sentence about stored environment values that Apply would overwrite or delete, or null. */
export function envWarning(plan: ImportPlan): string | null {
  if (plan.envChanges.length === 0) return null;
  if (plan.envProfiles === 0) {
    const removed = plan.envChanges.filter((change) => change.kind === "removed");
    return `Replace deletes the environment values of ${removed.length} removed profile(s): ${formatNames(removed.map((change) => change.name))}. They cannot be recovered from this app.`;
  }
  return `Existing environment values will be overwritten, deleted or made available to more providers for: ${formatNames(plan.envChanges.map((change) => change.name))}.`;
}

function labelWarning(plan: ImportPlan): string | null {
  if (plan.labelRevivals.length === 0) return null;
  return `Workspaces still carry the label of ${formatNames(plan.labelRevivals.map((item) => item.name))}. Importing them puts those workspaces back in the profile, and agents opened there may start using its environment.`;
}

/** The preview lines shown after a successful Check. Plain text. */
export function describePlan(plan: ImportPlan, mode: ImportMode): string[] {
  const lines: string[] = [];
  if (!plan.changed) {
    lines.push("Nothing to change. These profiles are already here.");
  } else if (mode === "merge") {
    lines.push(
      `Will add ${plan.added}, update ${plan.updated}, leave ${plan.unchanged} unchanged and keep ${plan.kept} other profile(s).`,
    );
  } else {
    const reorder = plan.reordered > 0 ? `reorder ${plan.reordered}, ` : "";
    const names = plan.removed > 0 ? `: ${formatNames(plan.removedNames)}` : "";
    lines.push(
      `Will add ${plan.added}, update ${plan.updated}, ${reorder}leave ${plan.unchanged} unchanged and remove ${plan.removed} profile(s)${names}.`,
    );
  }
  if (plan.envProfiles === 0) {
    lines.push(
      "This text does not include environment values. Profiles that stay keep their environment values.",
    );
  } else if (plan.envReplaced === 0) {
    lines.push(
      "This text includes environment values. They change the environment of no profile here and are stored unencrypted on the host.",
    );
  } else {
    lines.push(
      `This text includes environment values. They replace the environment of ${plan.envReplaced} profile(s) here and are stored unencrypted on the host.`,
    );
  }
  const env = envWarning(plan);
  if (env) lines.push(env);
  const labels = labelWarning(plan);
  if (labels) lines.push(labels);
  return lines;
}

/** The second-tap confirmation text, or null when Apply may save at once. */
export function confirmationText(plan: ImportPlan, mode: ImportMode): string | null {
  const env = envWarning(plan);
  const labels = labelWarning(plan);
  if (mode === "merge" && !env && !labels) return null;
  const parts: string[] = [];
  if (mode === "replace") {
    parts.push(
      `Replace ${plan.currentCount} profile(s) with ${plan.documentCount} from the text? Workspaces keep their labels. A workspace in a removed profile appears under another profile it also carries, or under Unassigned, and returns to the profile if you add it back. Devices that were viewing a removed profile show All until then and go back to that view when it is added again.`,
    );
  } else {
    parts.push("Apply this merge?");
  }
  if (env) parts.push(env);
  if (labels) parts.push(labels);
  return parts.join(" ");
}

/**
 * What a pending confirmation is bound to: its text plus the profiles it names. Null when Apply
 * needs no confirmation. A confirmation answered for one key never authorizes another.
 */
export function confirmationKey(plan: ImportPlan, mode: ImportMode): string | null {
  const text = confirmationText(plan, mode);
  if (text === null) return null;
  return JSON.stringify([
    text,
    plan.labelRevivals.map((item) => item.id),
    plan.envChanges.map((change) => `${change.id}:${change.kind}`),
  ]);
}

/** The line shown after a successful apply. */
export function importedSummary(plan: ImportPlan, mode: ImportMode): string {
  const removed = mode === "replace" ? `, ${plan.removed} removed` : "";
  const reordered = plan.reordered > 0 ? `, ${plan.reordered} reordered` : "";
  return `Imported: ${plan.added} added, ${plan.updated} updated${removed}${reordered}.`;
}

/** The line shown under the field after an export is created. */
export function exportSummary(count: number, envCount: number, includeEnv: boolean): string {
  return includeEnv
    ? `${count} profile(s) exported. Environment values: included for ${envCount} of them.`
    : `${count} profile(s) exported. Environment values: not included.`;
}
