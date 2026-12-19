import { type Profile, parseEnv } from "../shared/profiles";

/** What the editor holds while a profile is open: raw text fields, as typed. */
export interface EditDraft {
  name: string;
  envText: string;
  providers: string;
}

/**
 * The profile the editor saves: only name, environment and providers change; everything else
 * (id, icon, fields this version does not know) is carried over. Returns null for an empty name.
 */
export function editedProfile(profile: Profile, draft: EditDraft): Profile | null {
  const name = draft.name.trim();
  if (!name) return null;
  const envProviders = draft.providers
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return { ...profile, name, env: parseEnv(draft.envText), envProviders };
}
