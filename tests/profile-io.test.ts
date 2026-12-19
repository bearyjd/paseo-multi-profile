import { describe, expect, it, vi } from "vitest";
import { editedProfile } from "../client/profile-edit";
import {
  PROFILE_IO_FORMAT,
  PROFILE_IO_MAX_CHARS,
  PROFILE_IO_MAX_PROFILES,
  envWarning,
  buildExport,
  describePlan,
  parseProfileDocument,
  planImport,
  type ImportedProfile,
} from "../shared/profile-io";
import {
  type Profile,
  ProfileSchema,
  formatEnv,
  parseEnv,
  profilesEqual,
  profilesSettings,
} from "../shared/profiles";

const home: Profile = { id: "home", name: "Home", icon: "House", env: {}, envProviders: [] };
const work: Profile = {
  id: "work",
  name: "Work",
  icon: "Briefcase",
  env: { ANTHROPIC_API_KEY: "sk-work", TOKEN: "a=b c" },
  envProviders: ["claude"],
};
const defaults = [home, work];

function exported(profiles: Profile[], includeEnv: boolean): string {
  const built = buildExport(profiles, includeEnv);
  if (!built.ok) throw new Error(built.message);
  return built.text;
}

function parsed(text: string): ImportedProfile[] {
  const result = parseProfileDocument(text);
  if (!result.ok) throw new Error(result.errors.join(" | "));
  return result.profiles;
}

function errorsOf(text: string): string[] {
  const result = parseProfileDocument(text);
  if (result.ok) throw new Error("expected a failure");
  return result.errors;
}

function doc(profiles: unknown[], extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ format: PROFILE_IO_FORMAT, version: 1, includesEnv: false, profiles, ...extra });
}

const plain = (profile: ImportedProfile): Profile => {
  const { hasEnv: _hasEnv, ...rest } = profile;
  return rest;
};

describe("buildExport", () => {
  it("leaves env and envProviders out by default", () => {
    const result = JSON.parse(exported(defaults, false));
    expect(result.includesEnv).toBe(false);
    for (const entry of result.profiles) {
      expect(Object.hasOwn(entry, "env")).toBe(false);
      expect(Object.hasOwn(entry, "envProviders")).toBe(false);
    }
    expect(exported(defaults, false)).not.toContain("sk-work");
  });

  it("includes env and envProviders on every profile when asked, empty ones too", () => {
    const result = JSON.parse(exported(defaults, true));
    expect(result.includesEnv).toBe(true);
    expect(result.profiles[0].env).toEqual({});
    expect(result.profiles[0].envProviders).toEqual([]);
    expect(result.profiles[1].env.ANTHROPIC_API_KEY).toBe("sk-work");
  });

  it("is stable and keeps the stored order", () => {
    expect(exported(defaults, true)).toBe(exported(defaults, true));
    expect(JSON.parse(exported([work, home], false)).profiles.map((p: Profile) => p.id)).toEqual(["work", "home"]);
    expect(exported(defaults, false)).toBe(JSON.stringify(JSON.parse(exported(defaults, false)), null, 2));
  });

  it("reports counts", () => {
    const built = buildExport(defaults, true);
    expect(built.ok && built.count).toBe(2);
    expect(built.ok && built.envCount).toBe(1);
  });

  it("exports a field the schema gains later without code changes", () => {
    const future = { ...home, agent: { model: "x" } } as unknown as Profile;
    expect(JSON.parse(exported([future], false)).profiles[0].agent).toEqual({ model: "x" });
  });

  it("refuses an export that is too large to import again", () => {
    const big: Profile = { ...home, env: { BIG: "x".repeat(PROFILE_IO_MAX_CHARS) } };
    const small = buildExport([big], false);
    expect(small.ok).toBe(true);
    const result = buildExport([big], true);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe("too-large");
      expect(result.message).toContain("1,000,000");
    }
  });

  it("gives the no-profiles result for an empty list", () => {
    const result = buildExport([], false);
    expect(result).toMatchObject({ ok: false, reason: "empty", message: "There are no profiles to export." });
  });

  const base = (extra: Partial<Profile>): Profile => ({ id: "x", name: "X", icon: "User", env: {}, envProviders: [], ...extra });
  const violations: [string, Profile, string][] = [
    ["a whitespace-only name", base({ name: "   " }), "the name is empty."],
    ["a padded name", base({ name: " Work " }), "the name starts or ends with a space."],
    ["an invalid variable name", base({ env: { "A=B": "secret-1" } }), "an environment variable name is not valid."],
    ["a line break in a value", base({ env: { A: "line\nbreak-secret" } }), "an environment value has a line break, a NUL character or an edge space."],
    ["an edge space in a value", base({ env: { A: " edge-secret" } }), "an environment value has a line break, a NUL character or an edge space."],
    ["a repeated provider", base({ envProviders: ["claude", "claude"] }), "the provider list has a blank, repeated, padded or comma entry."],
    ["a blank provider", base({ envProviders: [" "] }), "the provider list has a blank, repeated, padded or comma entry."],
    ["a padded provider", base({ envProviders: [" claude "] }), "the provider list has a blank, repeated, padded or comma entry."],
    ["a comma in a provider", base({ envProviders: ["a,b"] }), "the provider list has a blank, repeated, padded or comma entry."],
  ];
  it.each(violations)("refuses a stored profile with %s, naming it and never showing values", (_label, bad, reason) => {
    const result = buildExport([home, bad], true);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("invalid");
    expect(result.message).toContain("Some stored profiles cannot be exported as they are");
    expect(result.message).toContain(`Profile 2 (${bad.name}): ${reason}`);
    expect(result.message).not.toContain("secret");
    expect(buildExport([home], true).ok).toBe(true);
  });

  it("a padded name is refused, and the trimmed name round trips", () => {
    const padded = base({ name: " Work " });
    expect(buildExport([padded], false).ok).toBe(false);
    const list = [base({ name: padded.name.trim() })];
    expect(parsed(exported(list, false)).map(plain)).toEqual(list.map((p) => ({ ...p, env: {}, envProviders: [] })));
  });

  it("refuses a duplicate id, and caps the listed problems at five lines", () => {
    const dup = buildExport([home, { ...home }], false);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.message).toContain("Profile 2 (Home): the id is used by profile 1.");
    const many = Array.from({ length: 8 }, (_, i) => base({ id: `b${i}`, name: " " }));
    const result = buildExport(many, false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.split("\n").filter((line) => line.startsWith("Profile ")).length).toBeLessThanOrEqual(5);
      expect(result.message).toContain("…and 3 more.");
    }
  });

  it("a padded provider list is refused instead of silently trimmed on the way back", () => {
    expect(buildExport([base({ envProviders: [" claude "] })], false).ok).toBe(false);
    expect(buildExport([base({ envProviders: ["claude"] })], true).ok).toBe(true);
  });

  it("refuses more than 200 profiles", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ ...home, id: `p${i}`, name: `P${i}` }));
    const result = buildExport(many, false);
    expect(result).toMatchObject({ ok: false, reason: "too-many" });
    if (!result.ok) expect(result.message).toBe("You have 201 profiles; export and import support up to 200.");
  });
});

describe("parseProfileDocument", () => {
  it("round trips the default profiles without env", () => {
    expect(parsed(exported(defaults, false)).map(plain)).toEqual(
      defaults.map((profile) => ({ ...profile, env: {}, envProviders: [] })),
    );
  });

  it("round trips env and providers exactly", () => {
    const tricky: Profile = {
      id: "t",
      name: "Tricky ünï",
      icon: "User",
      env: { A: "x=y", B: 'say "hi"', C: "it's # not a comment", D: "ключ", E: "" },
      envProviders: ["claude", "codex"],
    };
    const result = parsed(exported([tricky, work], true));
    expect(result.map(plain)).toEqual([tricky, work]);
    expect(result.every((profile) => profile.hasEnv)).toBe(true);
    expect(parsed(exported([tricky], false))[0].hasEnv).toBe(false);
  });

  it("does not echo engine messages for text that is not JSON", () => {
    const [message, ...rest] = errorsOf("{ nope");
    expect(rest).toEqual([]);
    expect(message).toBe("That is not valid JSON. Paste the whole text from Export, from the first { to the last }.");
  });

  it("gives the wrong-shape message for non-envelopes", () => {
    for (const text of ["[]", '"x"', "null", "5", "[{\"id\":\"home\",\"name\":\"Home\"}]", "true"]) {
      expect(errorsOf(text)).toEqual(["That is not a profiles export from this plugin."]);
    }
  });

  it("rejects wrong format, missing, zero, fractional and string versions", () => {
    const base = { format: PROFILE_IO_FORMAT, version: 1, includesEnv: false, profiles: [{ id: "a", name: "A" }] };
    expect(errorsOf(JSON.stringify({ ...base, format: "other" }))).toEqual([
      "That is not a profiles export from this plugin.",
    ]);
    const { version: _v, ...noVersion } = base;
    expect(parseProfileDocument(JSON.stringify(noVersion)).ok).toBe(false);
    for (const version of [0, 1.5, "1", -1, null]) {
      expect(parseProfileDocument(JSON.stringify({ ...base, version })).ok).toBe(false);
    }
    expect(parseProfileDocument(JSON.stringify({ ...base, includesEnv: "no" })).ok).toBe(false);
  });

  it("names a newer version", () => {
    const text = JSON.stringify({ format: PROFILE_IO_FORMAT, version: 2, includesEnv: false, profiles: [] });
    expect(errorsOf(text)).toEqual([
      "This export was made by a newer version of the plugin (format version 2). Update the plugin and try again.",
    ]);
    const old = JSON.stringify({ format: PROFILE_IO_FORMAT, version: 0, includesEnv: false, profiles: [] });
    expect(errorsOf(old)).toEqual(["Unsupported export version."]);
  });

  it("rejects over-long input before parsing it", () => {
    const text = "{".repeat(PROFILE_IO_MAX_CHARS + 1);
    expect(errorsOf(text)).toEqual([
      `That text is too large to import (${PROFILE_IO_MAX_CHARS + 1} characters; the limit is 1,000,000).`,
    ]);
  });

  it("rejects an empty list and more than 200 entries", () => {
    expect(errorsOf(doc([]))).toEqual(["The text contains no profiles."]);
    const many = Array.from({ length: PROFILE_IO_MAX_PROFILES + 1 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
    expect(errorsOf(doc(many))).toEqual(["The text contains 201 profiles; the limit is 200."]);
    expect(parseProfileDocument(doc(many.slice(0, 200))).ok).toBe(true);
  });

  it("uses the stored id rules and rejects bad ids, accepts a valid one", () => {
    for (const id of ["Work", "1abc", "a b", "", "-x"]) {
      const errors = errorsOf(doc([{ id, name: "X" }]));
      expect(errors[0]).toMatch(/^Profile 1: the id ".*" is not allowed\. Ids start with a lowercase letter/);
    }
    expect(parsed(doc([{ id: "a_b-1", name: "X" }]))[0].id).toBe("a_b-1");
  });

  it("truncates long ids and strips control characters in the message", () => {
    const [message] = errorsOf(doc([{ id: `A\u0007${"b".repeat(80)}`, name: "X" }]));
    expect(message).not.toContain("\u0007");
    expect(message.length).toBeLessThan(220);
  });

  it("rejects empty names, trims surrounding space", () => {
    expect(errorsOf(doc([{ id: "a", name: "" }]))).toEqual(["Profile 1: the name is empty."]);
    expect(errorsOf(doc([{ id: "a", name: "   " }]))).toEqual(["Profile 1: the name is empty."]);
    expect(parsed(doc([{ id: "a", name: "  Hi  " }]))[0].name).toBe("Hi");
  });

  it("rejects duplicate ids naming both positions", () => {
    expect(errorsOf(doc([{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "a", name: "A2" }]))).toEqual([
      'Profile 3: the id "a" is already used by profile 1.',
    ]);
  });

  it("bounds the duplicate id in the message", () => {
    const id = `a${"b".repeat(100000)}`;
    const [message] = errorsOf(doc([{ id, name: "A" }, { id, name: "B" }]));
    expect(message.length).toBeLessThan(220);
  });

  it("rejects bad env keys without echoing keys or values", () => {
    for (const key of ["1A", "A B", "A=B", "", "constructor", "__proto__"]) {
      const text = `{"format":"${PROFILE_IO_FORMAT}","version":1,"includesEnv":true,"profiles":[{"id":"a","name":"A","env":{${JSON.stringify(key)}:"hunter2"},"envProviders":[]}]}`;
      const errors = errorsOf(text);
      expect(errors).toEqual([
        "Profile 1: an environment variable name is not valid. Names use letters, digits and _, and do not start with a digit.",
      ]);
      expect(errors.join()).not.toContain("hunter2");
    }
    const ok = `{"format":"${PROFILE_IO_FORMAT}","version":1,"includesEnv":true,"profiles":[{"id":"a","name":"A","env":{"_A1":"v"},"envProviders":[]}]}`;
    expect(parsed(ok)[0].env).toEqual({ _A1: "v" });
  });

  it("checks the include flag against the keys that are present", () => {
    const entry = (extra: Record<string, unknown>) => ({ id: "a", name: "A", ...extra });
    const flag = (includesEnv: boolean, profile: unknown) => doc([profile], { includesEnv });
    const message = (state: string) =>
      `The text says environment values are ${state} but the profiles do not match. It may have been edited by hand.`;
    expect(errorsOf(flag(false, entry({ env: {} })))).toEqual([message("not included")]);
    expect(errorsOf(flag(false, entry({ envProviders: [] })))).toEqual([message("not included")]);
    expect(errorsOf(flag(true, entry({ env: { A: "1" } })))).toEqual([message("included")]);
    expect(errorsOf(flag(true, entry({ envProviders: ["claude"] })))).toEqual([message("included")]);
    expect(errorsOf(flag(true, entry({})))).toEqual([message("included")]);
    expect(parseProfileDocument(flag(true, entry({ env: {}, envProviders: [] }))).ok).toBe(true);
  });

  it("rejects a huge malformed list without one schema issue per entry", () => {
    const big = Array.from({ length: 130_000 }, () => 1);
    const text = doc([{ id: "a", name: "A", env: {}, envProviders: big }], { includesEnv: true });
    const issues = vi.spyOn(ProfileSchema, "safeParse");
    expect(errorsOf(text)).toEqual(["Profile 1: envProviders is not valid."]);
    expect(issues).not.toHaveBeenCalled();
    issues.mockRestore();
    expect(errorsOf(doc([{ id: "a", name: "A", env: { K: 1 }, envProviders: [] }], { includesEnv: true }))).toEqual([
      "Profile 1: env is not valid.",
    ]);
  });

  it("rejects env values the editor cannot keep, and keeps accepted ones editor-stable", () => {
    const withValue = (value: string) =>
      doc([{ id: "a", name: "A", env: { K: value }, envProviders: [] }], { includesEnv: true });
    for (const value of ["a\nb", "a\rb", "abc\u0000def", " lead", "trail ", "\tx"]) {
      expect(errorsOf(withValue(value))[0]).toMatch(/^Profile 1: an environment value has a line break/);
    }
    for (const value of ["", "a=b", "# not a comment", "q\"uo'te", "ünï", "a b"]) {
      const [profile] = parsed(withValue(value));
      expect(parseEnv(formatEnv(profile.env))).toEqual(profile.env);
      // An unrelated edit saved through the editor's own mapping keeps env byte for byte.
      const edited = editedProfile(plain(profile), {
        name: "Renamed",
        envText: formatEnv(profile.env),
        providers: profile.envProviders.join(", "),
      });
      expect(edited).not.toBeNull();
      expect(edited!.name).toBe("Renamed");
      expect(JSON.stringify(edited!.env)).toBe(JSON.stringify(profile.env));
    }
  });

  it("trims and de-duplicates providers, rejects blank ones", () => {
    const text = (providers: string[]) =>
      doc([{ id: "a", name: "A", env: {}, envProviders: providers }], { includesEnv: true });
    expect(parsed(text([" claude ", "claude", "codex"]))[0].envProviders).toEqual(["claude", "codex"]);
    expect(parseProfileDocument(text(["claude", "  "])).ok).toBe(false);
    expect(parseProfileDocument(text([""])).ok).toBe(false);
  });

  it("reports every invalid entry, capped at five lines plus a count", () => {
    const entries = Array.from({ length: 8 }, (_, i) => ({ id: `Bad${i}`, name: "X" }));
    const errors = errorsOf(doc(entries));
    expect(errors).toHaveLength(6);
    expect(errors[5]).toBe("…and 3 more problem(s).");
    expect(errors[0]).toMatch(/^Profile 1:/);
    expect(errors[4]).toMatch(/^Profile 5:/);
  });

  it("is not affected by proto keys", () => {
    const text = `{"format":"${PROFILE_IO_FORMAT}","version":1,"includesEnv":false,"__proto__":{"polluted":true},"profiles":[{"id":"a","name":"A","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}]}`;
    const result = parsed(text);
    expect(result).toHaveLength(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(result[0]).sort()).toEqual(["env", "envProviders", "hasEnv", "icon", "id", "name"]);
  });

  it("accepts a BOM, surrounding whitespace and CRLF; smart quotes are not JSON", () => {
    const text = exported(defaults, false);
    expect(parsed(`\uFEFF  ${text.replace(/\n/g, "\r\n")}\r\n `)).toHaveLength(2);
    expect(errorsOf(text.replace(/"/g, "\u201C"))[0]).toMatch(/^That is not valid JSON/);
  });

  it("is deterministic for generated stored lists: every export imports and equals", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const values = ["", "a=b", "x y", "ünï", "q\"", "#h", "plain"];
    for (let round = 0; round < 40; round++) {
      const count = 1 + next(6);
      const list: Profile[] = Array.from({ length: count }, (_, i) => ({
        id: `p${i}`,
        name: `Name ${next(100)}`,
        icon: "User",
        env: Object.fromEntries(Array.from({ length: next(4) }, (_, k) => [`K${k}`, values[next(values.length)]])),
        envProviders: next(2) ? ["claude"] : [],
      }));
      for (const include of [false, true]) {
        const built = buildExport(list, include);
        expect(built.ok).toBe(true);
        const back = parsed(exported(list, include)).map(plain);
        expect(back).toEqual(include ? list : list.map((p) => ({ ...p, env: {}, envProviders: [] })));
      }
    }
  });
});

describe("planImport", () => {
  const imported = (profiles: Profile[], includeEnv: boolean) => parsed(exported(profiles, includeEnv));
  const plan = (cur: Profile[], doc: ImportedProfile[], mode: "merge" | "replace", inUse: string[] = []) => {
    const result = planImport(cur, doc, mode, new Set(inUse));
    if (!result.ok) throw new Error(result.message);
    return result;
  };
  const extra: Profile = { id: "play", name: "Play", icon: "Gamepad", env: {}, envProviders: [] };

  it("merge keeps stored order, updates in place and appends new ones in document order", () => {
    const doc = imported(
      [
        { ...extra, id: "new2" },
        { ...work, name: "Job" },
        { ...extra, id: "new1" },
      ],
      false,
    );
    const result = plan([home, work], doc, "merge");
    expect(result.result.map((p) => p.id)).toEqual(["home", "work", "new2", "new1"]);
    expect(result.result[1].name).toBe("Job");
    expect(result).toMatchObject({ added: 2, updated: 1, unchanged: 0, removed: 0, kept: 1 });
  });

  it("merge with an env-free document keeps stored env on matches; new profiles get none", () => {
    const doc = imported([{ ...work, name: "Job", env: {}, envProviders: [] }, extra], false);
    const result = plan([home, work], doc, "merge");
    expect(result.result[1]).toEqual({ ...work, name: "Job" });
    expect(result.result[2]).toEqual(extra);
    expect(result.envChanges).toEqual([]);
  });

  it("merge with env replaces env wholesale", () => {
    const doc = imported([{ ...work, env: { ONLY: "1" }, envProviders: [] }], true);
    const result = plan([home, work], doc, "merge");
    expect(result.result[1].env).toEqual({ ONLY: "1" });
    expect(result.result[1].envProviders).toEqual([]);
    expect(result.envChanges).toEqual([{ id: "work", name: "Work", kind: "replaced", count: 2 }]);
  });

  it("replace gives the document's order and reports removed names", () => {
    const doc = imported([{ ...extra }, { ...home }], false);
    const result = plan([home, work], doc, "replace");
    expect(result.result.map((p) => p.id)).toEqual(["play", "home"]);
    expect(result).toMatchObject({ added: 1, removed: 1, unchanged: 1 });
    expect(result.removedNames).toEqual(["Work"]);
  });

  it("replace with an env-free document keeps env for same-id profiles", () => {
    const doc = imported([{ ...work, env: {}, envProviders: [] }, extra], false);
    const result = plan([home, work], doc, "replace");
    expect(result.result[0]).toEqual(work);
    expect(result.result[1]).toEqual(extra);
  });

  it("counts a mix and is idempotent", () => {
    const doc = imported([{ ...home, name: "H2" }, work, extra], false);
    const first = plan([home, work], doc, "merge");
    expect(first).toMatchObject({ added: 1, updated: 1, unchanged: 1, changed: true });
    const second = plan(first.result, doc, "merge");
    expect(second).toMatchObject({ added: 0, updated: 0, unchanged: 3, changed: false });
    const again = plan(first.result, doc, "replace");
    expect(again.changed).toBe(false);
  });

  it("counts a reorder in replace only", () => {
    const doc = imported([work, home], false);
    expect(plan([home, work], doc, "merge")).toMatchObject({ reordered: 0, changed: false });
    const replace = plan([home, work], doc, "replace");
    expect(replace).toMatchObject({ reordered: 2, added: 0, updated: 0, removed: 0, changed: true });
    expect(replace.result.map((p) => p.id)).toEqual(["work", "home"]);
  });

  it("reports env changes that overwrite or delete values", () => {
    const cleared = imported([{ ...work, env: {}, envProviders: [] }], true);
    expect(plan([home, work], cleared, "merge").envChanges).toEqual([
      { id: "work", name: "Work", kind: "cleared", count: 2 },
    ]);
    const homeOnly = imported([home], false);
    const replaceEnvFree = plan([home, work], homeOnly, "replace");
    expect(replaceEnvFree.envChanges).toEqual([{ id: "work", name: "Work", kind: "removed", count: 2 }]);
    expect(plan([home, work], homeOnly, "merge").envChanges).toEqual([]);
    const sameEnv = imported([work], true);
    expect(plan([home, work], sameEnv, "merge").envChanges).toEqual([]);
    expect(plan([home, work], homeOnly, "replace").envChanges.map((c) => c.id)).not.toContain("home");
  });

  it("reports label revivals for added ids that workspaces still carry", () => {
    const doc = imported([extra, { ...extra, id: "other" }, home], false);
    for (const mode of ["merge", "replace"] as const) {
      const result = plan([home, work], doc, mode, ["play", "home", "work", "unrelated"]);
      expect(result.labelRevivals).toEqual([{ id: "play", name: "Play" }]);
    }
    expect(plan([home], imported([extra], false), "merge", []).labelRevivals).toEqual([]);
  });

  it("refuses a merge that goes over 200 profiles", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ ...home, id: `p${i}`, name: `P${i}` }));
    const result = planImport(many, imported([extra], false), "merge", new Set());
    expect(result).toEqual({ ok: false, message: "Merging would give 201 profiles; the limit is 200." });
  });

  it("always yields a list the host schema accepts", () => {
    const docs = [imported(defaults, true), imported([extra, home], false), imported([work], true)];
    for (const document of docs) {
      for (const mode of ["merge", "replace"] as const) {
        const result = plan([home, work, extra], document, mode);
        expect(profilesSettings.schema.safeParse({ profiles: result.result }).success).toBe(true);
        expect(new Set(result.result.map((p) => p.id)).size).toBe(result.result.length);
        expect(result.result.every((p) => !("hasEnv" in p))).toBe(true);
      }
    }
  });

  it("uses profilesEqual for unchanged", () => {
    const result = plan([home, work], imported(defaults, true), "merge");
    expect(result.result.every((p, i) => profilesEqual(p, defaults[i]))).toBe(true);
    expect(result).toMatchObject({ added: 0, updated: 0, unchanged: 2, changed: false });
    const control = plan([home, work], imported([home, { ...work, name: "Job" }], true), "merge");
    expect(control).toMatchObject({ added: 0, updated: 1, unchanged: 1, changed: true });
  });
});

describe("review fixes (planning)", () => {
  const doc = (profiles: unknown[], includesEnv: boolean) => {
    const r = parseProfileDocument(JSON.stringify({ format: PROFILE_IO_FORMAT, version: 1, includesEnv, profiles }));
    if (!r.ok) throw new Error(r.errors.join());
    return r.profiles;
  };
  const stored = (id: string, name: string, env: Record<string, string>, envProviders: string[] = []): Profile => ({
    id,
    name,
    icon: "User",
    env,
    envProviders,
  });

  it("refuses a stored list with duplicate ids", () => {
    const plan = planImport(
      [stored("work", "Work", { A: "1" }), stored("work", "Work", { B: "2" })],
      doc([{ id: "work", name: "W", env: {}, envProviders: [] }], true),
      "merge",
      new Set(),
    );
    expect(plan.ok).toBe(false);
  });

  it("flags widening a provider restriction as an environment change", () => {
    const current = [stored("work", "Work", { A: "1" }, ["claude"])];
    const plan = planImport(current, doc([{ id: "work", name: "Work", env: { A: "1" }, envProviders: [] }], true), "merge", new Set());
    expect(plan.ok && plan.envChanges).toEqual([{ id: "work", name: "Work", kind: "broadened", count: 1 }]);
    const narrow = planImport(
      [stored("work", "Work", { A: "1" }, [])],
      doc([{ id: "work", name: "Work", env: { A: "1" }, envProviders: ["claude"] }], true),
      "merge",
      new Set(),
    );
    expect(narrow.ok && narrow.envChanges).toEqual([]);
  });

  it("names the stored profile, not the imported name, in the warning", () => {
    const plan = planImport(
      [stored("work", "Work", { A: "1" })],
      doc([{ id: "work", name: "Personal", env: {}, envProviders: [] }], true),
      "merge",
      new Set(),
    );
    expect(plan.ok && plan.envChanges[0].name).toBe("Work");
    expect(plan.ok && envWarning(plan)).toContain("Work");
    expect(plan.ok && envWarning(plan)).not.toContain("Personal");
  });

  it("rejects provider entries the editor would split", () => {
    const r = parseProfileDocument(
      JSON.stringify({
        format: PROFILE_IO_FORMAT,
        version: 1,
        includesEnv: true,
        profiles: [{ id: "a", name: "A", env: {}, envProviders: [","] }],
      }),
    );
    expect(r.ok).toBe(false);
    const built = buildExport([stored("a", "A", {}, ["x,y"])], true);
    expect(built.ok).toBe(false);
  });
});

describe("review fixes (round 2)", () => {
  const imp = (profiles: Profile[], includeEnv: boolean) => parsed(exported(profiles, includeEnv));
  const lines = (current: Profile[], document: ImportedProfile[], mode: "merge" | "replace" = "merge") => {
    const plan = planImport(current, document, mode, new Set());
    if (!plan.ok) throw new Error(plan.message);
    return { plan, text: describePlan(plan, mode).join("\n") };
  };

  it("five new profiles with env into an empty host replace no environment", () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ ...work, id: `n${i}`, name: `N${i}` }));
    const { plan, text } = lines([], imp(five, true));
    expect(plan.envProfiles).toBe(5);
    expect(plan.envReplaced).toBe(0);
    expect(text).toContain("They change the environment of no profile here");
    expect(text).not.toContain("replace the environment of 5");
  });

  it("an unchanged backup replaces nothing, and a differing one counts only those profiles", () => {
    expect(lines(defaults, imp(defaults, true)).plan.envReplaced).toBe(0);
    const changed = [home, { ...work, env: { ...work.env, EXTRA: "1" } }];
    const { plan, text } = lines(defaults, imp(changed, true));
    expect(plan.envReplaced).toBe(1);
    expect(text).toContain("They replace the environment of 1 profile(s) here");
    const providers = [home, { ...work, envProviders: [] }];
    expect(lines(defaults, imp(providers, true)).plan.envReplaced).toBe(1);
  });

  it("the editor mapping keeps imported credentials when only the name changes", () => {
    const [stored] = imp([{ ...work, env: { A: "x=y", B: "", C: "q z" } }], true);
    const draft = (over: object) => ({
      name: "New",
      envText: formatEnv(stored.env),
      providers: stored.envProviders.join(", "),
      ...over,
    });
    const edited = editedProfile(plain(stored), draft({}))!;
    expect(edited.env).toEqual(stored.env);
    expect(edited.envProviders).toEqual(["claude"]);
    expect(edited.icon).toBe("Briefcase");
    expect(editedProfile(plain(stored), draft({ name: "  " }))).toBeNull();
    expect(editedProfile(plain(stored), draft({ envText: "", providers: " a , ,b " }))).toMatchObject({
      env: {},
      envProviders: ["a", "b"],
    });
  });
});

describe("review fixes (round 3)", () => {
  const text = (profiles: unknown[]) =>
    JSON.stringify({ format: PROFILE_IO_FORMAT, version: 1, includesEnv: true, profiles });
  const entry = (envProviders: string[]) => ({ id: "work", name: "Work", icon: "Briefcase", env: work.env, envProviders });

  it("checks a document where Object.hasOwn does not exist", () => {
    const original = Object.hasOwn;
    // React Native JavaScriptCore of some supported versions lacks it.
    delete (Object as { hasOwn?: unknown }).hasOwn;
    try {
      expect(parseProfileDocument(text([entry([])])).ok).toBe(true);
    } finally {
      Object.hasOwn = original;
    }
  });

  it("rejects a provider name with a line break", () => {
    const result = parseProfileDocument(text([entry(["claude\ncodex"])]));
    expect(result.ok).toBe(false);
    expect(parseProfileDocument(text([entry(["claude\rcodex"])])).ok).toBe(false);
    expect(buildExport([{ ...work, envProviders: ["a\nb"] }], true).ok).toBe(false);
  });

  it("counts a provider list that was one line-broken name as changed", () => {
    const stored: Profile = { ...work, envProviders: ["claude\ncodex"] };
    const document = parseProfileDocument(text([entry(["claude", "codex"])]));
    if (!document.ok) throw new Error(document.errors.join());
    const result = planImport([stored], document.profiles, "merge", new Set());
    if (!result.ok) throw new Error(result.message);
    expect(result.envReplaced).toBe(1);
  });

  it("requires confirmation when a nonempty provider list gains a provider", () => {
    const stored: Profile = { ...work, envProviders: ["claude"] };
    const document = parseProfileDocument(text([entry(["claude", "codex"])]));
    if (!document.ok) throw new Error(document.errors.join());
    const result = planImport([stored], document.profiles, "merge", new Set());
    if (!result.ok) throw new Error(result.message);
    expect(result.envChanges.map((change) => change.id)).toEqual([work.id]);
  });

  it("detects provider broadening in linear time", () => {
    const many = Array.from({ length: 30000 }, (_, i) => `p${i}`);
    const stored: Profile = { ...work, envProviders: many };
    const document = parseProfileDocument(text([entry(many)]));
    if (!document.ok) throw new Error(document.errors.join());
    const started = Date.now();
    const result = planImport([stored], document.profiles, "merge", new Set());
    expect(Date.now() - started).toBeLessThan(150);
    expect(result.ok && result.envChanges).toEqual([]);
  });
});
