import { describe, expect, it } from "vitest";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { registerProfiles } from "../server/profiles";
import {
  PROFILE_IO_FORMAT,
  parseProfileDocument,
  planImport,
} from "../shared/profile-io";
import type { Profile } from "../shared/profiles";

const home: Profile = { id: "home", name: "Home", icon: "House", env: { HOME_KEY: "h" }, envProviders: [] };
const work: Profile = { id: "work", name: "Work", icon: "Briefcase", env: { WORK_KEY: "w" }, envProviders: [] };

type Hook = (payload: unknown, ctx: unknown) => Promise<unknown>;

function launcher(profiles: Profile[], labels: string[]) {
  const hooks = new Map<string, Hook>();
  const server = {
    registerSettings: () => ({ read: async () => ({ status: "ready", values: { profiles } }) }),
    addHook: (name: string, hook: Hook) => {
      hooks.set(name, hook);
      return () => {};
    },
  } as unknown as PluginServerContext;
  registerProfiles(server);
  const paseo = { workspaces: { ref: () => ({ refresh: async () => ({ labels }) }) } };
  return async (provider: string) =>
    (await hooks.get("agent.open.before")!({ request: { workspaceId: "w1", provider, env: {} } }, { paseo })) as
      | { env: Record<string, string> }
      | undefined;
}

function importedList(profiles: unknown[], includesEnv: boolean, current: Profile[], mode: "merge" | "replace") {
  const parsed = parseProfileDocument(
    JSON.stringify({ format: PROFILE_IO_FORMAT, version: 1, includesEnv, profiles }),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join());
  const plan = planImport(current, parsed.profiles, mode, new Set());
  if (!plan.ok) throw new Error(plan.message);
  return plan.result;
}

describe("agent hook after an import", () => {
  it("an env-free merge of an existing id still injects the preserved env", async () => {
    const result = importedList([{ id: "home", name: "Renamed" }], false, [home, work], "merge");
    const open = launcher(result, ["profile:home"]);
    expect((await open("claude"))?.env).toEqual({ HOME_KEY: "h" });
  });

  it("imported env is injected only for the listed providers", async () => {
    const result = importedList(
      [{ id: "home", name: "Home", env: { NEW: "1" }, envProviders: ["claude"] }],
      true,
      [home],
      "merge",
    );
    const open = launcher(result, ["profile:home"]);
    expect((await open("claude"))?.env).toEqual({ NEW: "1" });
    expect(await open("codex")).toBeUndefined();
  });

  it("a brand new profile from an env-free import injects nothing", async () => {
    const result = importedList([{ id: "fresh", name: "Fresh" }], false, [home], "merge");
    expect(await launcher(result, ["profile:fresh"])("claude")).toBeUndefined();
  });

  it("label precedence: Home is used while Work is absent, Work once it is imported", async () => {
    const labels = ["profile:work", "profile:home"];
    expect((await launcher([home], labels)("claude"))?.env).toEqual({ HOME_KEY: "h" });
    const result = importedList([{ id: "work", name: "Work", env: { WORK_KEY: "w" }, envProviders: [] }], true, [home], "merge");
    expect((await launcher(result, labels)("claude"))?.env).toEqual({ WORK_KEY: "w" });
  });

  it("a workspace with only a stale label gets no env", async () => {
    expect(await launcher([home], ["profile:gone"])("claude")).toBeUndefined();
  });
});
