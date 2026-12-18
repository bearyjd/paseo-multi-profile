import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Workspaces carry one label of the form `profile:<id>` to belong to a profile. */
export const PROFILE_LABEL_PREFIX = "profile:";
/** Workspace metadata key the New workspace field writes; the daemon turns it into a label. */
export const PROFILE_METADATA_KEY = "multi-profile.id";
/** Sentinel for the "show everything" and "no profile" views. */
export const ALL_PROFILES = "__all__";
export const UNASSIGNED = "__unassigned__";
export const RECENT_WORKSPACES = "__recent__";
export const PINNED_WORKSPACES = "__pinned__";
export const MAX_RECENT_WORKSPACES = 100;

export const ProfileSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]*$/),
  name: z.string().min(1),
  /** Lucide icon name shown beside the profile. */
  icon: z.string().default("User"),
  /** Optional separation of credentials: injected into every agent opened in this profile's workspaces. */
  env: z.record(z.string(), z.string()).default({}),
  /** Optional: only inject env for these providers (e.g. "claude"). Empty means all. */
  envProviders: z.array(z.string()).default([]),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** Shared with the daemon: the list of profiles. */
export const profilesSettings = defineSettings({
  id: "profiles",
  scope: "host",
  version: 1,
  schema: z.object({
    profiles: z.array(ProfileSchema).default([
      { id: "home", name: "Home", icon: "House", env: {}, envProviders: [] },
      { id: "work", name: "Work", icon: "Briefcase", env: {}, envProviders: [] },
    ]),
  }),
});

/** Which profile this device is looking at. Per device, so a phone can stay on work. */
export const activeSettings = defineSettings({
  id: "active",
  scope: "device",
  version: 1,
  schema: z.object({
    active: z.string().default(ALL_PROFILES),
    showUnassigned: z.boolean().default(true),
    /** Collapsed tree nodes, e.g. `p:work` or `g:work:<projectKey>`. */
    collapsed: z.array(z.string()).default([]),
  }),
});

export const DEFAULT_RECENT_LIMIT = 5;

/**
 * How many workspaces Recent shows. Its own document, not a field of \`active\`: a 0.2.1 client
 * rewrites \`active\` without fields it does not know, and a bad value here must not stop the
 * sidebar from reading the selected profile.
 */
export const recentSettings = defineSettings({
  id: "recent",
  scope: "device",
  version: 1,
  schema: z.object({
    limit: z.number().int().min(1).max(MAX_RECENT_WORKSPACES).default(DEFAULT_RECENT_LIMIT),
  }),
});

export const workspaceHistorySettings = defineSettings({
  id: "workspace-history",
  scope: "device",
  version: 1,
  schema: z.object({
    openedAt: z.record(z.string(), z.number()).default({}),
  }),
});

export function profileLabel(id: string): string {
  return `${PROFILE_LABEL_PREFIX}${id}`;
}

/** The profile id a workspace belongs to, or null. */
export function profileOf(labels: readonly string[]): string | null {
  const found = labels.find((label) => label.startsWith(PROFILE_LABEL_PREFIX));
  return found ? found.slice(PROFILE_LABEL_PREFIX.length) : null;
}

/** The first profile among the labels that is still in `known`, or null: a deleted profile's label is skipped. */
export function profileOfKnown(labels: readonly string[], known: ReadonlySet<string>): string | null {
  for (const label of profileLabelsOf(labels)) {
    const id = label.slice(PROFILE_LABEL_PREFIX.length);
    if (known.has(id)) return id;
  }
  return null;
}

/** Every `profile:<id>` label on a workspace. More than one means two clients assigned at once. */
export function profileLabelsOf(labels: readonly string[]): string[] {
  return labels.filter((label) => label.startsWith(PROFILE_LABEL_PREFIX));
}

/**
 * The label edits that make a workspace belong to exactly `next` (or to none). Add first, then
 * remove, so a failure part way keeps the workspace in a profile. Removes every other profile
 * label, not only the one the caller saw, so concurrent assignments cannot leave two behind.
 */
export function assignmentPlan(
  labels: readonly string[],
  next: string | null,
): { add: string | null; remove: string[] } {
  const target = next ? profileLabel(next) : null;
  return {
    add: target && !labels.includes(target) ? target : null,
    remove: profileLabelsOf(labels).filter((label) => label !== target),
  };
}

/** A profile id derived from `name` that is neither in `taken` nor still on any workspace. */
export function uniqueProfileId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = slugify(name);
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Profile ids that workspaces still carry as labels, whether or not the profile exists. */
export function profileIdsInUse(labelSets: Iterable<readonly string[]>): Set<string> {
  const ids = new Set<string>();
  for (const labels of labelSets) {
    for (const label of profileLabelsOf(labels)) ids.add(label.slice(PROFILE_LABEL_PREFIX.length));
  }
  return ids;
}

/** The device's chosen view, falling back to everything when its profile has been removed. */
export function resolveActive(active: string, profiles: readonly { id: string }[]): string {
  if ([ALL_PROFILES, UNASSIGNED, RECENT_WORKSPACES, PINNED_WORKSPACES].includes(active)) return active;
  return profiles.some((profile) => profile.id === active) ? active : ALL_PROFILES;
}

export function profilesEqual(a: Profile, b: Profile): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return /^[a-z]/.test(slug) ? slug : `p-${slug || "profile"}`;
}

/** Parse `KEY=value` lines. Blank lines and `#` comments are ignored. */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    env[key] = line.slice(eq + 1).trim();
  }
  return env;
}

export function formatEnv(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}
