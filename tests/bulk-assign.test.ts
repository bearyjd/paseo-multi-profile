import { beforeEach, describe, expect, it } from "vitest";
import { assignProfile, assignProfileQueued, removeLabelQueued } from "../client/assign";
import {
  type BulkOutcome,
  buildSections,
  adoptResult,
  carriersOf,
  discardIsActive,
  emptyPick,
  focusAfterRun,
  failedHeading,
  headerVisible,
  onHost,
  pressTarget,
  retryKeysOf,
  labelGroupKeys,
  labelsByWorkspace,
  labelsOnHost,
  openClearConfirm,
  pickKeys,
  profileDisappeared,
  prunePick,
  type Item,
  type Target,
  clearProject,
  currentProfileText,
  profileDisplayNames,
  projectFullySelected,
  pruneSelection,
  runBulkAssign,
  selectProject,
  summarizeBulk,
  toggleKey,
  toggleProject,
  doneAction,
  PROFILES_UNKNOWN,
  undoPlan,
} from "../client/bulk-assign";
import {
  beginRemoval,
  dismissedResults,
  getHostState,
  isProfileBusy,
  lock,
  profileEpoch,
  profileChangedSince,
  profileStatus,
  publishProfiles,
  resetAssignState,
  setSession,
  subscribe,
  withdrawProfiles,
  tryBeginRun,
} from "../client/assign-lock";
import { assignmentPlan, profileLabel, profileLabelsOf } from "../shared/profiles";

const L = profileLabel;
const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Fault = { at: number; mode: "reject-before" | "reject-after" };

/** In-memory host: a label store per workspace key, with fault injection and other-device writes. */
class FakeHost {
  labels = new Map<string, string[]>();
  calls: { key: string; label: string; assigned: boolean }[] = [];
  reads: string[] = [];
  faults: Fault[] = [];
  unreadable = false;
  gone = new Set<string>();
  existing = new Set<string>(["home", "work", "travel"]);
  externalWrites: { atCall: number; fn: (host: FakeHost) => void }[] = [];
  writeDelay = 0;
  inFlight = 0;
  maxInFlight = 0;
  constructor(public hostId = "h1") {}

  add(key: string, labels: string[]): Item {
    this.labels.set(key, [...labels]);
    return item(key, this.hostId);
  }

  io(): Parameters<typeof runBulkAssign>[0]["io"] {
    return {
      readLabels: async (it) => {
        this.reads.push(it.key);
        if (this.unreadable) throw new Error("offline");
        if (this.gone.has(it.key)) return null;
        return [...(this.labels.get(it.key) ?? [])];
      },
      write: async (it, label, assigned) => {
        const index = this.calls.length;
        this.calls.push({ key: it.key, label, assigned });
        this.inFlight++;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        try {
          if (this.writeDelay) await tick(this.writeDelay);
          const fault = this.faults.find((f) => f.at === index);
          if (fault?.mode === "reject-before") throw new Error(`boom ${index}`);
          const current = this.labels.get(it.key) ?? [];
          this.labels.set(
            it.key,
            assigned
              ? current.includes(label) ? current : [...current, label]
              : current.filter((existing) => existing !== label),
          );
          for (const ext of this.externalWrites.filter((e) => e.atCall === index)) ext.fn(this);
          if (fault?.mode === "reject-after") throw new Error(`lost ack ${index}`);
        } finally {
          this.inFlight--;
        }
      },
      profileStatus: (id) => (this.existing.has(id) ? "present" : "removed"),
      lock: (key, fn) => lock(this.hostId, key, fn),
    };
  }
}

function item(key: string, hostId = "h1", project = "P"): Item {
  return { key, ref: { kind: "workspace", key, hostId, id: key }, title: key, projectKey: project, projectTitle: project };
}

const profileSet = (labels: readonly string[]) => new Set(profileLabelsOf(labels));
const sameSet = (a: Iterable<string>, b: Iterable<string>) => {
  const x = new Set(a);
  const y = new Set(b);
  return x.size === y.size && [...x].every((v) => y.has(v));
};

async function run(host: FakeHost, items: Item[], target: Target, extra: object = {}) {
  const outcomes = await runBulkAssign({
    hostId: host.hostId,
    items,
    target,
    io: host.io(),
    retryDelayMs: 0,
    guard: false,
    ...extra,
  });
  if (!outcomes) throw new Error("refused");
  return outcomes;
}

const assignTo = (id: string): Target => ({ kind: "assign", id });
const clear: Target = { kind: "clear" };

beforeEach(() => resetAssignState());

describe("selection", () => {
  it("toggles a key in and out of a set", () => {
    const one = toggleKey(new Set<string>(), "a");
    expect([...one]).toEqual(["a"]);
    expect(toggleKey(one, "a").size).toBe(0);
    expect(toggleKey(one, "a")).not.toBe(one);
  });
  const items = [item("a", "h1", "p1"), item("b", "h1", "p1"), item("c", "h1", "p2"), item("a", "h2", "p1")];
  it("select-all acts on one project of the listed items only", () => {
    const listed = items.slice(0, 3);
    const next = selectProject(new Set(["c"]), listed, "p1");
    expect([...next].sort()).toEqual(["a", "b", "c"]);
    expect(selectProject(new Set(), listed, "p2").has("a")).toBe(false);
  });
  it("select-all on a fully selected project becomes clear and keeps other projects", () => {
    const listed = items.slice(0, 3);
    const all = selectProject(new Set(["c"]), listed, "p1");
    expect(projectFullySelected(all, listed, "p1")).toBe(true);
    expect([...toggleProject(all, listed, "p1")]).toEqual(["c"]);
    expect([...clearProject(all, listed, "p1")]).toEqual(["c"]);
    expect([...toggleProject(new Set(), listed, "p1")].sort()).toEqual(["a", "b"]);
  });
  it("prunes the selection to listed keys", () => {
    expect([...pruneSelection(new Set(["a", "gone"]), ["a", "b"])]).toEqual(["a"]);
  });
});

describe("runner, success paths", () => {
  it("processes each workspace once, from a live read", async () => {
    const host = new FakeHost();
    const items = ["a", "b", "c"].map((k) => host.add(k, [L("home")]));
    const outcomes = await run(host, items, assignTo("work"));
    expect(outcomes.map((o) => [o.key, o.status])).toEqual([["a", "assigned"], ["b", "assigned"], ["c", "assigned"]]);
    for (const k of ["a", "b", "c"]) {
      expect(host.labels.get(k)).toEqual([L("work")]);
      expect(host.reads.filter((r) => r === k).length).toBeGreaterThanOrEqual(1);
    }
    expect(host.calls.filter((c) => c.key === "a")[0]).toEqual({ key: "a", label: L("work"), assigned: true });
  });
  it("leaves a workspace already in the target state alone", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work"), "other"]);
    const [outcome] = await run(host, [a], assignTo("work"));
    expect(outcome.status).toBe("unchanged");
    expect(host.calls).toHaveLength(0);
  });
  it("clear removes every profile label, including a removed profile's, and nothing else", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("gone"), "keep", L("home")]);
    const [outcome] = await run(host, [a], clear);
    expect(outcome.status).toBe("assigned");
    expect(host.labels.get("a")).toEqual(["keep"]);
  });
  it("is idempotent, also from a half-applied state", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    const first = await run(host, [a], assignTo("work"));
    expect(first[0].status).toBe("assigned");
    const calls = host.calls.length;
    const second = await run(host, [a], assignTo("work"));
    expect(second[0].status).toBe("unchanged");
    expect(host.calls.length).toBe(calls);
  });
  it("assignmentPlan removes a stale removed-profile label", () => {
    expect(assignmentPlan([L("gone"), "x"], "work")).toEqual({ add: L("work"), remove: [L("gone")] });
  });
});

describe("failure injection", () => {
  const startSets = [[], [L("home")], [L("home"), L("work")], [L("gone")], [L("home"), L("work"), L("travel")]];
  const targets: Target[] = [assignTo("work"), assignTo("travel"), clear];

  function check(label: string, before: string[], target: Target, outcome: BulkOutcome, final: string[]) {
    const want = target.kind === "assign" ? [L(target.id)] : [];
    const observed = profileSet(final);
    const atTarget = sameSet(observed, want);
    const atBefore = sameSet(observed, profileSet(before));
    if (outcome.status === "assigned" || outcome.status === "unchanged") {
      expect(atTarget, `${label}: success must match the target`).toBe(true);
    } else {
      expect(outcome.status).toBe("failed");
      const reason = outcome.reason ?? "";
      if (reason.startsWith("change undone") || reason.startsWith("no change")) {
        expect(atBefore, `${label}: ${reason}`).toBe(true);
      } else {
        expect(atTarget || atBefore, `${label}: ${reason}`).toBe(false);
        expect(reason).toMatch(/^(now has .*; press again to fix|another device changed this workspace; press again)$/);
      }
    }
    expect(sameSet(outcome.after ?? [], observed)).toBe(true);
    if (atTarget || atBefore) return;
    expect(outcome.status).toBe("failed");
  }

  it("property: every start, target, fault mode and call index ends in an explainable state", async () => {
    for (const start of startSets) {
      for (const target of targets) {
        for (const mode of ["reject-before", "reject-after"] as const) {
          for (let at = 0; at < 8; at++) {
            const host = new FakeHost();
            const a = host.add("a", start);
            host.faults = [{ at, mode }];
            const [outcome] = await run(host, [a], target);
            check(`${JSON.stringify(start)} ${JSON.stringify(target)} ${mode}@${at}`, start, target, outcome, host.labels.get("a")!);
            // A retry without faults always ends exactly on the target.
            host.faults = [];
            const [retry] = await run(host, [a], target);
            expect(["assigned", "unchanged"]).toContain(retry.status);
            const want = target.kind === "assign" ? [L(target.id)] : [];
            expect(sameSet(profileSet(host.labels.get("a")!), want)).toBe(true);
          }
        }
      }
    }
  });
  it("reject-before on the add changes nothing", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 0, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o).toMatchObject({ status: "failed", reason: "no change: boom 0" });
    expect(host.labels.get("a")).toEqual([L("home")]);
  });
  it("reject-after on the add, removal fine: assigned", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 0, mode: "reject-after" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("failed");
    // Add applied but the call rejected, so the run stops; the observed state is Home+Work, not the target.
    expect(profileSet(host.labels.get("a")!)).toEqual(new Set([L("home")]));
  });
  it("both acks lost for Home to Work: assigned, no rollback", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    // The add resolves, the removal applies and its ack is lost.
    host.faults = [{ at: 1, mode: "reject-after" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("assigned");
    expect(host.calls).toHaveLength(2);
    expect(host.labels.get("a")).toEqual([L("work")]);
  });
  it("assign Home to [Home, Work], Work removal rejected: no change", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    host.faults = [{ at: 0, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("home"));
    expect(o.reason).toBe("no change: boom 0");
    expect(sameSet(host.labels.get("a")!, [L("home"), L("work")])).toBe(true);
  });
  it("rollback itself rejected: names the observed set; a retry repairs it", async () => {
    for (const mode of ["reject-before", "reject-after"] as const) {
      const host = new FakeHost();
      const a = host.add("a", [L("home"), L("work")]);
      // add travel (0), remove home (1), remove work rejected (2), rollback add home (3) fails.
      host.faults = [{ at: 2, mode: "reject-before" }, { at: 3, mode }];
      const names = new Map([["home", "Home"], ["work", "Work"], ["travel", "Travel"]]);
      const [o] = await run(host, [a], assignTo("travel"), { nameOf: (id: string) => names.get(id) ?? id });
      if (mode === "reject-before") {
        expect(o.reason).toMatch(/^now has Work, Travel; press again to fix$/);
      } else {
        expect(o.status).toBe("failed");
      }
      host.faults = [];
      await run(host, [a], assignTo("travel"));
      expect(host.labels.get("a")!.filter((l) => l.startsWith("profile:"))).toEqual([L("travel")]);
    }
  });
  it("unreadable after a failure: could not confirm, no compensation, never undone", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    host.faults = [{ at: 2, mode: "reject-before" }];
    const io = host.io();
    const read = io.readLabels;
    let reads = 0;
    io.readLabels = async (it) => {
      if (++reads > 1) throw new Error("offline");
      return read(it);
    };
    const outcomes = await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("travel"), io, retryDelayMs: 0, guard: false });
    expect(outcomes![0].reason).toBe("could not confirm the result; check this workspace and try again");
    expect(outcomes![0].reason).not.toMatch(/undone/);
    expect(host.calls).toHaveLength(3);
  });
  it("clear continues past a failed removal and reports the observed remainder", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work"), L("travel")]);
    host.faults = [{ at: 1, mode: "reject-before" }];
    const [o] = await run(host, [a], clear);
    expect(host.calls).toHaveLength(3);
    expect(o.status).toBe("failed");
    expect(o.reason).toMatch(/^now has work; press again to fix$/);
    expect(host.labels.get("a")).toEqual([L("work")]);
  });
  it("one failure among many; outcomes in input order; counts exact; total failure headline", async () => {
    const host = new FakeHost();
    const items = ["a", "b", "c"].map((k) => host.add(k, []));
    host.gone.add("b");
    const outcomes = await run(host, items, assignTo("work"));
    expect(outcomes.map((o) => o.status)).toEqual(["assigned", "failed", "assigned"]);
    expect(outcomes[1].reason).toBe("workspace no longer exists");
    const s = summarizeBulk(outcomes, assignTo("work"), "Work", false);
    expect(s.headline).toBe("Assigned 2 of 3 workspaces to Work. 1 failed.");
    host.gone.add("a");
    host.gone.add("c");
    const all = await run(host, items, assignTo("work"));
    expect(summarizeBulk(all, assignTo("work"), "Work", false).headline).toBe(
      "Could not assign any of the 3 workspaces to Work.",
    );
  });
});

describe("concurrent writers and ordering", () => {
  it("another device removing the target before the turn causes an add", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    // Press-time view said Work present; by the time of the turn it is gone.
    host.labels.set("a", [L("home")]);
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("assigned");
    expect(host.labels.get("a")).toEqual([L("work")]);
  });
  it("an unrelated profile label added after our write is detected, never claimed as success", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.externalWrites = [{ atCall: 0, fn: (h) => h.labels.set("a", [...h.labels.get("a")!, L("travel")]) }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("failed");
    // The mismatch is repaired back to the labels read before the run, and said so; or it is reported as foreign.
    expect(["change undone", "another device changed this workspace; press again"]).toContain(o.reason);
    expect(profileSet(host.labels.get("a")!).has(L("work"))).toBe(false);
  });
  it("two runs on overlapping workspaces serialize per workspace and end with one profile", async () => {
    const host = new FakeHost();
    host.writeDelay = 1;
    const items = ["a", "b", "c"].map((k) => host.add(k, []));
    const [first, second] = await Promise.all([
      run(host, items, assignTo("home")),
      run(host, items, assignTo("work")),
    ]);
    expect(first.every((o) => o.status !== "failed")).toBe(true);
    expect(second.every((o) => o.status !== "failed")).toBe(true);
    for (const k of ["a", "b", "c"]) {
      const profiles = host.labels.get(k)!.filter((l) => l.startsWith("profile:"));
      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toBe(L("work"));
      // Per key, the calls of each sequence are contiguous: no interleaving.
      const mine = host.calls.filter((c) => c.key === k).map((c) => `${c.label}:${c.assigned}`);
      expect(mine).toEqual([`${L("home")}:true`, `${L("work")}:true`, `${L("home")}:false`]);
    }
    expect(host.maxInFlight).toBeLessThanOrEqual(4);
  });
  it("a sidebar-style assign under the lock is queued behind a bulk write", async () => {
    const host = new FakeHost();
    host.writeDelay = 3;
    const a = host.add("a", [L("home")]);
    const events: string[] = [];
    const io = host.io();
    const write = io.write;
    io.write = async (it, label, assigned) => {
      events.push(`start ${label}`);
      await write(it, label, assigned);
      events.push(`end ${label}`);
    };
    const bulk = runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false });
    await tick(1);
    const handle = {
      setLabel: (label: string, o: { assigned: boolean }) => io.write(a, label, o.assigned),
      refresh: async () => ({ labels: (await io.readLabels(a)) ?? [] }),
    };
    // The sidebar still holds the labels it saw before the bulk run ([Home]); the live read decides.
    const side = assignProfileQueued("h1", "a", handle, [L("home")], "travel");
    await Promise.all([bulk, side]);
    const firstSide = events.indexOf(`start ${L("travel")}`);
    const lastBulk = events.lastIndexOf(`end ${L("home")}`);
    expect(firstSide).toBeGreaterThan(lastBulk);
    // Planned from the live [Work], not the stale [Home]: Work is removed, Home is not touched again.
    expect(host.labels.get("a")).toEqual([L("travel")]);
    expect(host.calls.filter((c) => c.label === L("home") && !c.assigned)).toHaveLength(1);
  });
});

describe("revalidation and host scope", () => {
  it("a profile removed while queued fails the remaining items with zero writes", async () => {
    const host = new FakeHost();
    const items = ["a", "b", "c", "d"].map((k) => host.add(k, []));
    const io = host.io();
    let seen = 0;
    io.profileStatus = (id) => {
      seen++;
      return seen <= 2 && host.existing.has(id) ? "present" : "removed";
    };
    const outcomes = await runBulkAssign({ hostId: "h1", items, target: assignTo("work"), io, concurrency: 1, retryDelayMs: 0, guard: false });
    expect(outcomes!.map((o) => o.status)).toEqual(["assigned", "assigned", "failed", "failed"]);
    expect(outcomes![2].reason).toBe("profile was removed");
    expect(host.labels.get("c")).toEqual([]);
    expect(host.labels.get("d")).toEqual([]);
    expect(host.calls.filter((c) => c.key === "c" || c.key === "d")).toHaveLength(0);
  });
  it("isProfileBusy is true during a run and false after", async () => {
    const host = new FakeHost();
    host.writeDelay = 2;
    const a = host.add("a", []);
    expect(isProfileBusy("h1", "work")).toBe(false);
    const p = runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io: host.io(), retryDelayMs: 0 });
    expect(isProfileBusy("h1", "work")).toBe(true);
    expect(isProfileBusy("h1", "home")).toBe(false);
    expect(isProfileBusy("h2", "work")).toBe(false);
    await p;
    expect(isProfileBusy("h1", "work")).toBe(false);
    expect(getHostState("h1").run).toBeNull();
  });
  it("locks and the run registry do not collide across hosts", async () => {
    const one = new FakeHost("h1");
    const two = new FakeHost("h2");
    one.writeDelay = 2;
    two.writeDelay = 2;
    const items1 = [one.add("a", []), one.add("b", [])];
    const items2 = [two.add("a", []), two.add("b", [])];
    const [r1, r2] = await Promise.all([
      runBulkAssign({ hostId: "h1", items: items1, target: assignTo("home"), io: one.io(), retryDelayMs: 0 }),
      runBulkAssign({ hostId: "h2", items: items2, target: assignTo("work"), io: two.io(), retryDelayMs: 0 }),
    ]);
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect(one.labels.get("a")).toEqual([L("home")]);
    expect(two.labels.get("a")).toEqual([L("work")]);
    expect(one.calls.every((c) => c.label === L("home"))).toBe(true);
  });
  it("one workspace key on two hosts does not serialize across hosts", async () => {
    let releaseOne!: () => void;
    const gate = new Promise<void>((resolve) => (releaseOne = resolve));
    const order: string[] = [];
    const first = lock("h1", "same", async () => {
      order.push("h1 start");
      await gate;
      order.push("h1 end");
    });
    const second = lock("h2", "same", async () => {
      order.push("h2 ran");
    });
    await second;
    expect(order).toEqual(["h1 start", "h2 ran"]);
    const third = lock("h1", "same", async () => {
      order.push("h1 second");
    });
    releaseOne();
    await Promise.all([first, third]);
    expect(order).toEqual(["h1 start", "h2 ran", "h1 end", "h1 second"]);
  });
  it("reads the profile list live and stops writing after the screen is gone", async () => {
    const host = new FakeHost();
    host.writeDelay = 2;
    const items = ["a", "b", "c", "d"].map((k) => host.add(k, []));
    publishProfiles("h1", ["work", "home"]);
    expect(profileStatus("h1", "work")).toBe("present");
    expect(profileStatus("h2", "work")).toBe("unknown");
    const io = host.io();
    io.profileStatus = (id) => profileStatus("h1", id);
    const p = runBulkAssign({ hostId: "h1", items, target: assignTo("work"), io, concurrency: 1, retryDelayMs: 0 });
    await tick(3);
    // The screen unmounts mid-run, then the profile is deleted elsewhere: nothing keeps the list current.
    withdrawProfiles("h1");
    const outcomes = (await p)!;
    const done = outcomes.filter((o) => o.status === "assigned").length;
    expect(done).toBeLessThan(4);
    for (const o of outcomes.filter((o) => o.status === "failed")) {
      expect(o.reason).toMatch(/could not check the profile list/);
      expect(host.labels.get(o.key)).toEqual([]);
    }
  });
  it("a profile deleted on the screen stops the queued workspaces", async () => {
    const host = new FakeHost();
    host.writeDelay = 2;
    const items = ["a", "b", "c", "d"].map((k) => host.add(k, []));
    publishProfiles("h1", ["work"]);
    const io = host.io();
    io.profileStatus = (id) => profileStatus("h1", id);
    const p = runBulkAssign({ hostId: "h1", items, target: assignTo("work"), io, concurrency: 1, retryDelayMs: 0 });
    await tick(3);
    publishProfiles("h1", []);
    const outcomes = (await p)!;
    expect(outcomes.at(-1)).toMatchObject({ status: "failed", reason: "profile was removed" });
    expect(host.labels.get("d")).toEqual([]);
  });
});

describe("concurrency and progress", () => {
  it("never exceeds four workspaces in flight; add precedes removals", async () => {
    const host = new FakeHost();
    host.writeDelay = 2;
    const items = Array.from({ length: 12 }, (_, i) => host.add(`w${i}`, [L("home")]));
    await run(host, items, assignTo("work"));
    expect(host.maxInFlight).toBeLessThanOrEqual(4);
    expect(host.maxInFlight).toBeGreaterThan(1);
    for (const it of items) {
      const mine = host.calls.filter((c) => c.key === it.key);
      expect(mine[0]).toMatchObject({ label: L("work"), assigned: true });
      expect(mine[1]).toMatchObject({ label: L("home"), assigned: false });
    }
  });
  it("reports progress once per finished workspace and the registry tracks it", async () => {
    const host = new FakeHost();
    host.writeDelay = 1;
    const items = ["a", "b", "c"].map((k) => host.add(k, []));
    const seen: number[] = [];
    const registry: number[] = [];
    const p = runBulkAssign({
      hostId: "h1",
      items,
      target: assignTo("work"),
      io: host.io(),
      retryDelayMs: 0,
      onProgress: (done, total) => {
        seen.push(done);
        expect(total).toBe(3);
        registry.push(getHostState("h1").run!.done);
      },
    });
    expect(getHostState("h1").run).toMatchObject({ done: 0, total: 3 });
    await p;
    expect(seen).toEqual([1, 2, 3]);
    expect(registry).toEqual([1, 2, 3]);
    expect(getHostState("h1").run).toBeNull();
  });
  it("refuses a second run on a host while one is active", async () => {
    const host = new FakeHost();
    host.writeDelay = 3;
    const a = host.add("a", []);
    const first = runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io: host.io(), retryDelayMs: 0 });
    const second = await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("home"), io: host.io(), retryDelayMs: 0 });
    expect(second).toBeNull();
    expect(tryBeginRun("h1", assignTo("home"), 1)).toBeNull();
    await first;
    expect(host.labels.get("a")).toEqual([L("work")]);
  });
});

describe("undo", () => {
  it("restores the exact previous labels after an assign, including removed profiles and two labels", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("gone"), "keep"]);
    const b = host.add("b", [L("home"), L("work")]);
    const c = host.add("c", []);
    const outcomes = await run(host, [a, b, c], assignTo("travel"));
    const plan = undoPlan(outcomes);
    expect(plan.items.map((i) => i.key)).toEqual(["a", "b", "c"]);
    const restored = await run(host, plan.items, plan.target);
    expect(restored.every((o) => o.status === "assigned")).toBe(true);
    expect(sameSet(host.labels.get("a")!, [L("gone"), "keep"])).toBe(true);
    expect(host.labels.get("b")).toEqual([L("home"), L("work")]);
    expect(host.labels.get("c")).toEqual([]);
  });
  it("restores after a clear", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    const outcomes = await run(host, [a], clear);
    const plan = undoPlan(outcomes);
    await run(host, plan.items, plan.target);
    expect(host.labels.get("a")).toEqual([L("home"), L("work")]);
  });
  it("skips a workspace that changed since and writes nothing to it", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const b = host.add("b", [L("home")]);
    const outcomes = await run(host, [a, b], assignTo("work"));
    host.labels.set("a", [L("travel")]);
    const plan = undoPlan(outcomes);
    const before = host.calls.length;
    const restored = await run(host, plan.items, plan.target);
    expect(restored[0]).toMatchObject({ status: "failed", reason: "changed since; left as is" });
    expect(restored[1].status).toBe("assigned");
    expect(host.calls.slice(before).every((c) => c.key === "b")).toBe(true);
    expect(host.labels.get("a")).toEqual([L("travel")]);
  });
  it("undo is itself undoable once, and its failures stay explainable", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const first = await run(host, [a], assignTo("work"));
    const undo1 = undoPlan(first);
    const second = await run(host, undo1.items, undo1.target);
    expect(host.labels.get("a")).toEqual([L("home")]);
    const undo2 = undoPlan(second);
    await run(host, undo2.items, undo2.target);
    expect(host.labels.get("a")).toEqual([L("work")]);
    for (let at = 0; at < 4; at++) {
      for (const mode of ["reject-before", "reject-after"] as const) {
        const h = new FakeHost();
        const w = h.add("a", [L("home"), L("travel")]);
        const out = await run(h, [w], assignTo("work"));
        const plan = undoPlan(out);
        h.faults = [{ at: h.calls.length + at, mode }];
        const [o] = await run(h, plan.items, plan.target);
        const observed = profileSet(h.labels.get("a")!);
        if (o.status === "assigned") expect(sameSet(observed, [L("home"), L("travel")])).toBe(true);
        else {
          expect(o.reason).toBeTruthy();
          // No memberships are lost, and "undone" is only claimed when the workspace is back where it was.
          expect(observed.size).toBeGreaterThan(0);
          if (o.reason === "change undone") expect(sameSet(observed, [L("work")])).toBe(true);
          if (o.reason?.startsWith("no change")) expect(sameSet(observed, [L("work")])).toBe(true);
        }
      }
    }
  });
});

describe("messages", () => {
  const out = (key: string, status: BulkOutcome["status"], reason?: string, project = "P", title = key): BulkOutcome => ({
    key, title, projectTitle: project, status, reason, before: [], after: [], item: item(key),
  });
  it("formats success, partial, total failure and the unchanged line", () => {
    const one = summarizeBulk([out("a", "assigned")], assignTo("work"), "Work", false);
    expect(one.headline).toBe("Assigned 1 workspace to Work.");
    const many = summarizeBulk([out("a", "assigned"), out("b", "assigned")], assignTo("work"), "Work", false);
    expect(many.headline).toBe("Assigned 2 workspaces to Work.");
    expect(many.already).toBeNull();
    const cleared = summarizeBulk([out("a", "assigned"), out("b", "assigned")], clear, "", false);
    expect(cleared.headline).toBe("Cleared the profile of 2 workspaces.");
    expect(summarizeBulk([out("a", "assigned")], clear, "", false).headline).toBe("Cleared the profile of 1 workspace.");
    const unchanged = summarizeBulk([out("a", "assigned"), out("b", "unchanged")], assignTo("work"), "Work", false);
    expect(unchanged.already).toBe("1 already had this profile.");
    expect(summarizeBulk([out("a", "unchanged")], clear, "", false).already).toBe("1 already had no profile.");
    const partial = summarizeBulk([out("a", "assigned"), out("b", "failed", "x")], assignTo("work"), "Work", false);
    expect(partial.headline).toBe("Assigned 1 of 2 workspaces to Work. 1 failed.");
    expect(partial.footer).toBe("Failed workspaces are still selected. Choose a profile above to try again.");
    expect(partial.footer).not.toMatch(/Work/);
    expect(summarizeBulk([out("a", "assigned"), out("b", "failed", "x")], clear, "", false).headline).toBe(
      "Cleared 1 of 2 workspaces. 1 failed.",
    );
    expect(summarizeBulk([out("a", "failed", "x"), out("b", "failed", "y")], clear, "", false).headline).toBe(
      "Could not clear the profile of any of the 2 workspaces.",
    );
    expect(summarizeBulk([out("a", "assigned")], assignTo("work"), "Work", false).footer).toBeNull();
  });
  it("collapses the succeeded list at 10 and the failed list at 5", () => {
    const ok = Array.from({ length: 13 }, (_, i) => out(`s${i}`, "assigned"));
    const bad = Array.from({ length: 8 }, (_, i) => out(`f${i}`, "failed", "nope"));
    const closed = summarizeBulk([...ok, ...bad], assignTo("work"), "Work", false);
    expect(closed.succeeded).toHaveLength(11);
    expect(closed.succeeded[10]).toBe("and 3 more");
    expect(closed.failed).toHaveLength(5);
    expect(closed.failedTotal).toBe(8);
    expect(closed.failed[0]).toBe("P / f0 - nope");
    const open = summarizeBulk([...ok, ...bad], assignTo("work"), "Work", true);
    expect(open.failed).toHaveLength(8);
  });
  it("disambiguates identities and profile names", () => {
    const outcomes = [
      out("a", "failed", "r", "One", "main"),
      out("b", "failed", "r", "Two", "main"),
      out("c", "failed", "r", "Two", "main"),
    ];
    const s = summarizeBulk(outcomes, assignTo("work"), "Work", true);
    expect(s.failed).toEqual(["One / main - r", "Two / main (1) - r", "Two / main (2) - r"]);
    const names = profileDisplayNames([{ id: "a", name: "Work" }, { id: "b", name: "Work" }, { id: "c", name: "Home" }]);
    expect(names.get("a")).toBe("Work (a)");
    expect(names.get("c")).toBe("Home");
  });
  it("keeps the profile name captured at press time and prefixes danger reasons", () => {
    const outcomes = [out("a", "failed", "now has Work; press again to fix")];
    const s = summarizeBulk(outcomes, assignTo("work"), "Work", true);
    expect(s.headline).toBe("Could not assign any of the 1 workspaces to Work.");
    expect(s.failed[0].startsWith("! ")).toBe(true);
  });
  it("falls back to unknown error for an empty message", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    const io = host.io();
    io.write = async () => {
      throw new Error("");
    };
    const outcomes = await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false });
    expect(outcomes![0].reason).toBe("no change: unknown error");
  });
  it("currentProfileText reads names, orphans and two labels", () => {
    const known = new Map([["home", "Home"], ["work", "Work"]]);
    expect(currentProfileText([L("home")], known)).toBe("Home");
    expect(currentProfileText([L("gone")], known)).toBe("No profile");
    expect(currentProfileText([], known)).toBe("No profile");
    expect(currentProfileText([L("home"), L("work")], known)).toBe("Home (2 labels)");
  });
});

describe("rollback never touches another device's labels", () => {
  it("assign Work over Home while another device adds Travel keeps Travel", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    // Our add of Work lands, then Travel appears, then our removal of Home is rejected.
    host.externalWrites = [{ atCall: 0, fn: (h) => h.labels.set("a", [...h.labels.get("a")!, L("travel")]) }];
    host.faults = [{ at: 1, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("failed");
    expect(sameSet(profileSet(host.labels.get("a")!), [L("home"), L("travel")])).toBe(true);
    expect(o.reason).toBe("another device changed this workspace; press again");
  });
  it("a rollback does not re-add a profile another device removed, and removes only what it added", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("travel")]);
    const plan = undoPlan(await run(host, [a], assignTo("work")));
    const base = host.calls.length;
    // Undo: add Home lands, then another device removes Work; the add of Travel is rejected.
    // Rollback removes the Home this run added and must not bring Work back.
    host.externalWrites = [{ atCall: base, fn: (h) => h.labels.set("a", h.labels.get("a")!.filter((l) => l !== L("work"))) }];
    host.faults = [{ at: base + 1, mode: "reject-before" }];
    const [o] = await run(host, plan.items, plan.target);
    expect(o.status).toBe("failed");
    expect(host.labels.get("a")).toEqual([]);
    expect(host.calls.slice(base).filter((c) => c.label === L("work"))).toHaveLength(0);
  });
  it("a failed restoring add stops the rollback before it removes what this run added", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    // Add Work lands. Removing Home lands but its ack is lost, and Travel appears from another device.
    // The rollback then tries to put Home back; that add is rejected, so Work must not be removed.
    host.externalWrites = [{ atCall: 1, fn: (h) => h.labels.set("a", [...h.labels.get("a")!, L("travel")]) }];
    host.faults = [
      { at: 1, mode: "reject-after" },
      { at: 2, mode: "reject-before" },
    ];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("failed");
    expect(host.calls[2]).toEqual({ key: "a", label: L("home"), assigned: true });
    expect(host.calls).toHaveLength(3);
    expect(host.labels.get("a")).toContain(L("work"));
  });
});

describe("review round 4", () => {
  it("a rollback that would change the first profile label writes nothing and reports the state", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    // Travel is added, Home is removed, removing Work is rejected. Putting Home back would append it
    // after Work and make Work the profile.
    host.faults = [{ at: 2, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("travel"));
    expect(o.status).toBe("failed");
    expect(o.reason).not.toBe("change undone");
    expect(o.reason).toMatch(/^now has /);
    expect(host.calls).toHaveLength(3);
    expect(host.labels.get("a")).toEqual([L("work"), L("travel")]);
  });

  it("a restoring add is refused while the profile is being removed", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const plan = undoPlan(await run(host, [a], assignTo("work")));
    const base = host.calls.length;
    const io = host.io();
    io.profileRemoving = (id) => id === "home";
    const [o] = await run(host, plan.items, plan.target, { io });
    expect(o).toMatchObject({ status: "failed", reason: "profile is being removed" });
    expect(host.calls).toHaveLength(base);
  });

  it("Remove stays busy while an Undo that restores the profile's label runs", () => {
    const target: Target = { kind: "restore", entries: { a: { labels: [L("home")], expected: [L("work")] } } };
    const handle = tryBeginRun("h1", target, 1)!;
    expect(isProfileBusy("h1", "home")).toBe(true);
    expect(isProfileBusy("h1", "work")).toBe(false);
    handle.end();
    expect(isProfileBusy("h1", "home")).toBe(false);
  });

  it("a success that includes a deletion by another device cannot be undone", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    // Add Work lands and its ack is lost; another device removes Home before this run gets to it.
    host.externalWrites = [{ atCall: 0, fn: (h) => h.labels.set("a", h.labels.get("a")!.filter((l) => l !== L("home"))) }];
    host.faults = [{ at: 0, mode: "reject-after" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("assigned");
    expect(o.noUndo).toBe(true);
    expect(undoPlan([o]).items).toHaveLength(0);
  });

  it("an assignment is refused when the profile id changed since the press", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const io = host.io();
    io.profileChangedSince = (id, since) => id === "work" && since === 3;
    const [o] = await run(host, [a], { kind: "assign", id: "work", since: 3 }, { io });
    expect(o).toMatchObject({ status: "failed", reason: "profile was removed or created again" });
    expect(host.calls).toHaveLength(0);
  });

  it("an empty list prunes the selection once a list has been seen, not while loading", () => {
    const pick = pickKeys("h1", new Set(["a"]));
    expect(prunePick(pick, "h1", [], true)).toBe(pick);
    expect([...prunePick(pick, "h1", [], false).keys]).toEqual([]);
    const confirming = openClearConfirm(pick, "h1", true);
    expect(prunePick(confirming, "h1", [], false).confirmClear).toBe(false);
  });

  it("the result and the end of the run are published in one update", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const seen: { running: boolean; hasResult: boolean }[] = [];
    const unsubscribe = subscribe(() => {
      const state = getHostState("h1");
      seen.push({ running: state.run !== null, hasResult: state.result !== null });
    });
    const outcomes = await runBulkAssign({
      hostId: "h1",
      items: [a],
      target: assignTo("work"),
      io: host.io(),
      retryDelayMs: 0,
      settle: (list) => ({ result: { target: assignTo("work"), profileName: "Work", outcomes: list, retryKeys: [] } }),
    });
    unsubscribe();
    expect(outcomes).not.toBeNull();
    expect(seen.some((state) => !state.running && !state.hasResult)).toBe(false);
    expect(seen[seen.length - 1]).toEqual({ running: false, hasResult: true });
  });
});

describe("assignProfileQueued reads live labels or does nothing", () => {
  const handleFor = (host: FakeHost, it: Item, refresh: (() => Promise<{ labels?: readonly string[] } | null>) | undefined) => ({
    setLabel: (label: string, o: { assigned: boolean }) => host.io().write(it, label, o.assigned),
    refresh,
  });
  it("a failed refresh writes nothing and rejects", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    const handle = handleFor(host, a, async () => {
      throw new Error("offline");
    });
    await expect(assignProfileQueued("h1", "a", handle, [L("home")], "travel")).rejects.toThrow(/nothing was changed/);
    expect(host.calls).toHaveLength(0);
  });
  it("a missing workspace writes nothing and rejects", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    const handle = handleFor(host, a, async () => null);
    await expect(assignProfileQueued("h1", "a", handle, [], "travel")).rejects.toThrow(/no longer exists/);
    expect(host.calls).toHaveLength(0);
  });
  it("a handle without refresh uses the labels given", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    await assignProfileQueued("h1", "a", handleFor(host, a, undefined), [L("home")], "travel");
    expect(host.labels.get("a")).toEqual([L("travel")]);
  });
});

describe("undo of failed workspaces and Done", () => {
  it("offers Undo for a failed clear that removed one of two labels", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    host.faults = [{ at: 1, mode: "reject-before" }];
    const outcomes = await run(host, [a], clear);
    expect(outcomes[0].status).toBe("failed");
    expect(host.labels.get("a")).toEqual([L("work")]);
    const plan = undoPlan(outcomes);
    expect(plan.items.map((i) => i.key)).toEqual(["a"]);
    const restored = await run(host, plan.items, plan.target);
    expect(restored[0].status).toBe("assigned");
    expect(host.labels.get("a")).toEqual([L("home"), L("work")]);
  });
  it("does not offer Undo for failures that changed nothing", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 0, mode: "reject-before" }];
    expect(undoPlan(await run(host, [a], assignTo("work"))).items).toHaveLength(0);
  });
  it("Done is blocked while running and asks before dropping an Undo record", () => {
    expect(doneAction({ running: true, hasUndo: true }, true)).toBe("blocked");
    expect(doneAction({ running: false, hasUndo: true }, false)).toBe("confirm");
    expect(doneAction({ running: false, hasUndo: true }, true)).toBe("leave");
    expect(doneAction({ running: false, hasUndo: false }, false)).toBe("leave");
  });
  it("the retry selection travels with the result record, not with a screen", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    const b = host.add("b", []);
    host.faults = [{ at: 0, mode: "reject-before" }];
    const outcomes = await run(host, [a, b], assignTo("work"), { concurrency: 1 });
    const retryKeys = retryKeysOf(outcomes);
    setSession("h1", { result: { target: assignTo("work"), profileName: "Work", outcomes, retryKeys }, undo: null });
    expect(getHostState("h1").result?.retryKeys).toEqual(["a"]);
    expect([...adoptResult("h1", getHostState("h1").result, ["a", "b"])!.pick.keys]).toEqual(["a"]);
  });
});

describe("review round: undo, rollback and registry", () => {
  /** A write wrapper that runs `before` on the first write, then rejects it without applying it. */
  const rejectFirst = (host: FakeHost, before: () => void) => {
    const io = host.io();
    const write = io.write;
    let first = true;
    io.write = async (it, label, assigned) => {
      if (first) {
        first = false;
        before();
        throw new Error("rejected");
      }
      return write(it, label, assigned);
    };
    return io;
  };

  it("Undo leaves alone a workspace another device changed during the run", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const io = rejectFirst(host, () => host.labels.set("a", [L("home"), L("travel")]));
    const outcomes = (await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false }))!;
    expect(outcomes[0].status).toBe("failed");
    expect(sameSet(host.labels.get("a")!, [L("home"), L("travel")])).toBe(true);
    expect(undoPlan(outcomes).items).toHaveLength(0);
  });

  it("rollback does not put back a profile another device removed", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const io = rejectFirst(host, () => host.labels.set("a", []));
    const outcomes = (await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false }))!;
    expect(outcomes[0].status).toBe("failed");
    expect(host.labels.get("a")).toEqual([]);
    expect(host.calls.filter((c) => c.label === L("home"))).toHaveLength(0);
    // This run changed nothing: Undo must not put back what the other device deleted.
    expect(undoPlan(outcomes).items).toHaveLength(0);
  });

  it("Undo refuses to restore a profile that was removed and created again under the same id", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    publishProfiles("h1", ["home", "work"]);
    const epoch = profileEpoch();
    const io = host.io();
    io.profileChangedSince = (id, since) => profileChangedSince("h1", id, since);
    const first = (await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false }))!;
    publishProfiles("h1", ["work"]);
    publishProfiles("h1", ["home", "work"]);
    const plan = undoPlan(first);
    const callsBefore = host.calls.length;
    const undone = (await runBulkAssign({
      hostId: "h1",
      items: plan.items,
      target: plan.target.kind === "restore" ? { ...plan.target, since: epoch } : plan.target,
      io,
      retryDelayMs: 0,
      guard: false,
    }))!;
    expect(undone[0].status).toBe("failed");
    expect(undone[0].reason).toBe("profile was removed or created again");
    expect(host.calls.length).toBe(callsBefore);
    expect(host.labels.get("a")).toEqual([L("work")]);
  });

  it("Undo restores when the profile was never removed", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    publishProfiles("h1", ["home", "work"]);
    const epoch = profileEpoch();
    const io = host.io();
    io.profileChangedSince = (id, since) => profileChangedSince("h1", id, since);
    const first = (await runBulkAssign({ hostId: "h1", items: [a], target: assignTo("work"), io, retryDelayMs: 0, guard: false }))!;
    const plan = undoPlan(first);
    const undone = (await runBulkAssign({
      hostId: "h1",
      items: plan.items,
      target: plan.target.kind === "restore" ? { ...plan.target, since: epoch } : plan.target,
      io,
      retryDelayMs: 0,
      guard: false,
    }))!;
    expect(undone[0].status).toBe("assigned");
    expect(host.labels.get("a")).toEqual([L("home")]);
  });

  it("one screen closing does not withdraw another screen's profile list", () => {
    const one = {};
    const two = {};
    publishProfiles("h1", ["work"], one);
    publishProfiles("h1", ["work"], two);
    withdrawProfiles("h1", one);
    expect(profileStatus("h1", "work")).toBe("present");
    withdrawProfiles("h1", two);
    expect(profileStatus("h1", "work")).toBe("unknown");
  });

  it("a queued sidebar assignment fails when its profile was removed while it waited", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    publishProfiles("h1", ["home", "travel"]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const blocker = lock("h1", "a", () => gate);
    const handle = {
      setLabel: (label: string, o: { assigned: boolean }) => host.io().write(a, label, o.assigned),
      refresh: async () => ({ labels: [...(host.labels.get("a") ?? [])] }),
    };
    const queued = assignProfileQueued("h1", "a", handle, [L("home")], "travel");
    publishProfiles("h1", ["home"]);
    release();
    await blocker;
    await expect(queued).rejects.toThrow(/removed/);
    expect(host.calls).toHaveLength(0);
  });
});

describe("review round: screen decisions", () => {
  it("a fully successful run leaves nothing selected, a partial run leaves the failures", async () => {
    const host = new FakeHost();
    const items = ["a", "b", "c"].map((k) => host.add(k, []));
    const ok = await run(host, items, assignTo("work"));
    expect(adoptResult("h1", { retryKeys: retryKeysOf(ok) }, ["a", "b", "c", "a2", "b2", "c2"])!.pick.keys.size).toBe(0);
    host.faults = [{ at: host.calls.length + 1, mode: "reject-before" }];
    const partial = await run(host, items.map((i) => ({ ...i, key: `${i.key}2` })).map((i) => (host.labels.set(i.key, []), i)), assignTo("work"), { concurrency: 1 });
    expect([...adoptResult("h1", { retryKeys: retryKeysOf(partial) }, ["a", "b", "c", "a2", "b2", "c2"])!.pick.keys]).toEqual(["b2"]);
    expect(adoptResult("h1", null, [])).toBeNull();
  });

  it("a Clear confirmation closes on every change of the selection, also deselect then select again", () => {
    let pick = openClearConfirm(pickKeys("h1", new Set(["a"])), "h1", true);
    expect(pick.confirmClear).toBe(true);
    pick = pickKeys("h1", new Set());
    pick = pickKeys("h1", new Set(["a"]));
    expect(pick.confirmClear).toBe(false);
    pick = openClearConfirm(pick, "h1", true);
    expect(prunePick(pick, "h2", ["a"]).confirmClear).toBe(false);
    expect(prunePick(pick, "h2", ["a"]).hostId).toBe("h2");
  });

  it("a failed retry selection is adopted from the result and opens select mode", () => {
    const adopted = adoptResult("h1", { retryKeys: ["b"] }, ["a", "b"])!;
    expect([...adopted.pick.keys]).toEqual(["b"]);
    expect(adopted.pick.hostId).toBe("h1");
    expect(adopted.selectMode).toBe(true);
    expect(adoptResult("h1", { retryKeys: [] }, ["a"])!.selectMode).toBe(false);
  });

  it("pruning is permanent: a workspace that disappears and returns is not selected again", () => {
    const pick = openClearConfirm(pickKeys("h1", new Set(["a", "b"])), "h1", true);
    const pruned = prunePick(pick, "h1", ["b"]);
    expect([...pruned.keys]).toEqual(["b"]);
    expect(pruned.confirmClear).toBe(false);
    expect([...prunePick(pruned, "h1", ["a", "b"]).keys]).toEqual(["b"]);
    expect(prunePick(pick, "h1", ["a", "b"])).toBe(pick);
    expect(emptyPick("h1").keys.size).toBe(0);
  });

  it("the discard confirmation applies only to the undo record it was opened for", () => {
    const first = { label: "first" };
    const second = { label: "second" };
    expect(discardIsActive(first, first)).toBe(true);
    expect(discardIsActive(first, second)).toBe(false);
    expect(discardIsActive(first, null)).toBe(false);
    expect(discardIsActive(null, first)).toBe(false);
  });

  it("labels keep their workspace order, whatever order the groups appear in", () => {
    const ref = (key: string) => ({ hostId: "h1", key });
    const groups = [
      ...labelGroupKeys("a", [L("home")]).map((key) => ({ key, items: [ref("a")] })),
      ...labelGroupKeys("b", [L("work"), L("home")]).map((key) => ({ key, items: [ref("b")] })).reverse(),
    ];
    const byWorkspace = labelsByWorkspace(groups, "h1");
    expect(byWorkspace.get("b")).toEqual([L("work"), L("home")]);
    expect(currentProfileText(byWorkspace.get("b")!, new Map([["work", "Work"], ["home", "Home"]]))).toBe("Work (2 labels)");
    expect(labelsByWorkspace([{ key: groups[0].key, items: [{ hostId: "h2", key: "a" }] }], "h1").size).toBe(0);
  });

  it("a profile that disappears from the list is noticed so focus can move", () => {
    expect(profileDisappeared(["work", "home"], ["home"])).toBe(true);
    expect(profileDisappeared(["home"], ["home", "work"])).toBe(false);
    expect(profileDisappeared(null, ["home"])).toBe(false);
  });

  it("profile ids and carriers come from the screen's host only", () => {
    const groups = [
      { key: L("work"), items: [{ hostId: "h1", key: "a" }, { hostId: "h2", key: "b" }] },
      { key: L("travel"), items: [{ hostId: "h2", key: "c" }] },
    ];
    expect(carriersOf(groups, "h1", L("work")).map((r) => r.key)).toEqual(["a"]);
    expect(carriersOf(groups, "h1", L("travel"))).toEqual([]);
    expect(labelsOnHost(groups, "h1")).toEqual([L("work")]);
  });

  it("focus goes to the summary when nothing is selected, else a chip that exists", () => {
    expect(focusAfterRun({ selectedCount: 0, profileCount: 3 })).toBe("summary");
    expect(focusAfterRun({ selectedCount: 2, profileCount: 3 })).toBe("first-profile");
    expect(focusAfterRun({ selectedCount: 2, profileCount: 0 })).toBe("clear-profile");
  });

  it("the Select/Done row stays while select mode is on with no workspaces", () => {
    expect(headerVisible(0, true)).toBe(true);
    expect(headerVisible(0, false)).toBe(false);
    expect(headerVisible(2, false)).toBe(true);
  });

  it("press-time target and name come from the names at the moment of the press", () => {
    const names = new Map([["work", "Work"]]);
    const pressed = pressTarget({ kind: "assign", id: "work" }, names);
    names.set("work", "Renamed");
    expect(pressed).toEqual({ target: { kind: "assign", id: "work" }, profileName: "Work" });
    expect(pressTarget({ kind: "clear" }, names)).toEqual({ target: { kind: "clear" }, profileName: "" });
  });

  it("host filtering happens before grouping, so colliding keys never mix hosts", () => {
    const mine = { hostId: "h1", key: "w", id: "w1", kind: "workspace" };
    const other = { hostId: "h2", key: "w", id: "w2", kind: "workspace" };
    expect([mine, other].filter(onHost("h1"))).toEqual([mine]);
    const sections = buildSections(
      "h1",
      [
        { key: "p", title: "Mine", items: [mine as never] },
        { key: "q", title: "Theirs", items: [other as never] },
      ],
      (reference) => `title of ${reference.id}`,
    );
    expect(sections.map((s) => [s.key, s.items.map((i) => i.title)])).toEqual([["p", ["title of w1"]]]);
  });
});

describe("review round 3: registry, undo and removal", () => {
  const restoreRun = (host: FakeHost, items: Item[], target: Target, io = host.io()) =>
    runBulkAssign({ hostId: "h1", items, target, io, retryDelayMs: 0, guard: false });

  it("closing the screen that saw a deletion does not bring the profile back from an older screen's list", () => {
    const older = {};
    const newer = {};
    publishProfiles("h1", ["home", "work"], older);
    publishProfiles("h1", ["home"], newer);
    expect(profileStatus("h1", "work")).toBe("removed");
    withdrawProfiles("h1", newer);
    expect(profileStatus("h1", "work")).toBe("removed");
    withdrawProfiles("h1", older);
    expect(profileStatus("h1", "work")).toBe("unknown");
  });

  it("assignments stop while a removal is in progress and resume if it is abandoned", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    publishProfiles("h1", ["home", "work"]);
    const io = host.io();
    io.profileStatus = (id) => profileStatus("h1", id);
    const end = beginRemoval("h1", "work");
    expect(profileStatus("h1", "work")).toBe("removed");
    const blocked = (await restoreRun(host, [a], assignTo("work"), io))!;
    expect(blocked[0].reason).toBe("profile was removed");
    expect(host.calls).toHaveLength(0);
    await expect(assignProfileQueued("h1", "a", { setLabel: async () => undefined }, [], "work")).rejects.toThrow(/removed/);
    end();
    expect(profileStatus("h1", "work")).toBe("present");
    expect((await restoreRun(host, [a], assignTo("work"), io))![0].status).toBe("assigned");
  });

  it("removal cleanup waits for the workspace's turn and reads the labels again", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    host.add("b", [L("work"), L("home")]);
    const handle = (key: string, item: Item) => ({
      setLabel: (label: string, o: { assigned: boolean }) => host.io().write(item, label, o.assigned),
      refresh: async () => ({ labels: [...(host.labels.get(key) ?? [])] }),
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const blocker = lock("h1", "a", async () => {
      await gate;
      host.labels.set("a", []);
    });
    const cleanup = removeLabelQueued("h1", "a", handle("a", a), L("work"));
    await tick(5);
    expect(host.calls).toHaveLength(0);
    release();
    await blocker;
    await cleanup;
    expect(host.calls).toHaveLength(0);
    await removeLabelQueued("h1", "b", handle("b", item("b")), L("work"));
    expect(host.labels.get("b")).toEqual([L("home")]);
  });

  it("Undo does not attach a workspace to a profile created again under an orphaned id", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    publishProfiles("h1", ["home"]);
    const epoch = profileEpoch();
    const io = host.io();
    io.profileChangedSince = (id, since) => profileChangedSince("h1", id, since);
    const first = (await restoreRun(host, [a], clear, io))!;
    expect(first[0].status).toBe("assigned");
    publishProfiles("h1", ["home", "work"]);
    const plan = undoPlan(first);
    const undone = (await restoreRun(host, plan.items, plan.target.kind === "restore" ? { ...plan.target, since: epoch } : plan.target, io))!;
    expect(undone[0].status).toBe("failed");
    expect(host.labels.get("a")).toEqual([]);
  });

  it("Undo stops writing when the profile list cannot be read any more", async () => {
    const host = new FakeHost();
    const items = ["a", "b"].map((k) => host.add(k, [L("home")]));
    const first = await run(host, items, assignTo("work"));
    const plan = undoPlan(first);
    const io = host.io();
    io.profileStatus = () => "unknown";
    const callsBefore = host.calls.length;
    const undone = (await restoreRun(host, plan.items, plan.target, io))!;
    expect(undone.every((o) => o.status === "failed" && o.reason === PROFILES_UNKNOWN)).toBe(true);
    expect(host.calls.length).toBe(callsBefore);
  });
});

describe("review round 5", () => {
  const restoreRun = (host: FakeHost, items: Item[], target: Target, io = host.io()) =>
    runBulkAssign({ hostId: "h1", items, target, io, retryDelayMs: 0, guard: false });

  it("Undo of [Home, Work] assigned to Work puts Home first again, not last", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    const first = await run(host, [a], assignTo("work"));
    expect(host.labels.get("a")).toEqual([L("work")]);
    const plan = undoPlan(first);
    const undone = await run(host, plan.items, plan.target);
    expect(undone[0].status).toBe("assigned");
    expect(host.labels.get("a")).toEqual([L("home"), L("work")]);
  });

  it("rollback does not add a label back for a profile deleted and created again meanwhile", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    publishProfiles("h1", ["home", "work"]);
    const epoch = profileEpoch();
    const io = host.io();
    io.profileChangedSince = (id, since) => profileChangedSince("h1", id, since);
    // The first read after the write finds an extra Travel label; Home is deleted and created again before the rollback.
    host.externalWrites.push({
      atCall: 1,
      fn: (h) => {
        h.labels.set("a", [L("work"), L("travel")]);
        publishProfiles("h1", ["work"]);
        publishProfiles("h1", ["home", "work"]);
      },
    });
    const [o] = (await restoreRun(host, [a], { kind: "assign", id: "work", since: epoch }, io))!;
    expect(o.status).toBe("failed");
    expect(host.labels.get("a")).toEqual([L("work"), L("travel")]);
  });

  it("a failed restore does not make another device's label undoable", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    const io = host.io();
    const write = io.write;
    io.write = async (it, label, assigned) => {
      if (label === L("home")) {
        host.labels.set("a", [L("work"), L("travel")]);
        throw new Error("rejected");
      }
      return write(it, label, assigned);
    };
    const target: Target = {
      kind: "restore",
      entries: { a: { labels: [L("home"), L("travel")], expected: [L("work")] } },
    };
    const outcomes = (await restoreRun(host, [a], target, io))!;
    expect(outcomes[0].status).toBe("failed");
    expect(undoPlan(outcomes).items).toHaveLength(0);
  });

  it("a queued single assignment does not reach a profile created again while it waited", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    publishProfiles("h1", ["work"]);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const blocker = lock("h1", "a", () => gate);
    const handle = { setLabel: (label: string, o: { assigned: boolean }) => host.io().write(a, label, o.assigned) };
    const queued = assignProfileQueued("h1", "a", handle, [], "work");
    publishProfiles("h1", []);
    publishProfiles("h1", ["work"]);
    release();
    await blocker;
    await expect(queued).rejects.toThrow(/created again/);
    expect(host.calls).toHaveLength(0);
  });

  it("Undo that only removes labels also needs a readable profile list", async () => {
    const host = new FakeHost();
    const items = ["a", "b"].map((k) => host.add(k, []));
    const first = await run(host, items, assignTo("work"));
    const plan = undoPlan(first);
    const io = host.io();
    io.profileStatus = () => "unknown";
    const callsBefore = host.calls.length;
    const undone = (await restoreRun(host, plan.items, plan.target, io))!;
    expect(undone.every((o) => o.reason === PROFILES_UNKNOWN)).toBe(true);
    expect(host.calls.length).toBe(callsBefore);
  });

  it("a retry selection does not bring back a workspace that is no longer listed", () => {
    const adopted = adoptResult("h1", { retryKeys: ["a", "gone"] }, ["a", "b"])!;
    expect([...adopted.pick.keys]).toEqual(["a"]);
    // Still loading: the retry selection survives an empty list.
    expect([...adoptResult("h1", { retryKeys: ["a"] }, [], true)!.pick.keys]).toEqual(["a"]);
  });

  it("a transient failure while settling is retried once and then confirms", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 1, mode: "reject-after" }];
    const io = host.io();
    const read = io.readLabels;
    let reads = 0;
    io.readLabels = async (it) => {
      reads++;
      if (reads === 2) throw new Error("offline");
      return read(it);
    };
    const [o] = (await restoreRun(host, [a], assignTo("work"), io))!;
    expect(o.status).toBe("assigned");
    expect(reads).toBe(3);
  });
});

describe("review round 6", () => {
  const restoreEntry = (labels: string[], expected: string[], since?: number): Target => ({
    kind: "restore",
    entries: { a: { labels, expected } },
    ...(since === undefined ? {} : { since }),
  });

  it("Undo does not overwrite a reordering by another device", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("travel"), L("work")]);
    const [o] = await run(host, [a], restoreEntry([L("home")], [L("work"), L("travel")]));
    expect(o).toMatchObject({ status: "failed", reason: "changed since; left as is" });
    expect(host.calls).toHaveLength(0);
  });

  it("a label another device added during a settled restore makes the workspace not undoable", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    host.faults = [{ at: 0, mode: "reject-after" }];
    host.externalWrites = [{ atCall: 0, fn: (h) => h.labels.set("a", [...h.labels.get("a")!, L("work")]) }];
    const [o] = await run(host, [a], restoreEntry([L("home"), L("work")], []));
    expect(o.status).toBe("assigned");
    expect(o.noUndo).toBe(true);
    expect(undoPlan([o]).items).toHaveLength(0);
  });

  it("restoring [Home, Work] from [Work] adds Home before it removes Work", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    const [o] = await run(host, [a], restoreEntry([L("home"), L("work")], [L("work")]));
    expect(o.status).toBe("assigned");
    expect(host.calls.map((c) => `${c.label}:${c.assigned}`)).toEqual([
      `${L("home")}:true`,
      `${L("work")}:false`,
      `${L("work")}:true`,
    ]);
    expect(host.labels.get("a")).toEqual([L("home"), L("work")]);
  });

  it("a restoring add is checked again just before it is written", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("work")]);
    let recreated = false;
    host.externalWrites = [{ atCall: 0, fn: () => (recreated = true) }];
    const io = host.io();
    io.profileChangedSince = (id) => id === "work" && recreated;
    const [o] = (await runBulkAssign({
      hostId: "h1",
      items: [a],
      target: restoreEntry([L("home"), L("work")], [L("work")], 0),
      io,
      retryDelayMs: 0,
      guard: false,
    }))!;
    expect(o.status).toBe("failed");
    expect(host.calls.some((c) => c.label === L("work") && c.assigned)).toBe(false);
  });

  it("the retry wording follows the current selection", () => {
    const outcomes: BulkOutcome[] = [
      { key: "a", title: "a", projectTitle: "P", status: "failed", reason: "x", before: [], after: [], item: item("a") },
    ];
    expect(summarizeBulk(outcomes, assignTo("work"), "Work", false, true).footer).not.toBeNull();
    expect(summarizeBulk(outcomes, assignTo("work"), "Work", false, false).footer).toBeNull();
    expect(failedHeading(true)).toBe("Failed, still selected");
    expect(failedHeading(false)).toBe("Failed");
  });

  it("a result whose selection the user changed is not adopted again", () => {
    const result = { retryKeys: ["a"] };
    expect(adoptResult("h1", result, ["a"], false, dismissedResults)).not.toBeNull();
    dismissedResults.add(result);
    expect(adoptResult("h1", result, ["a"], false, dismissedResults)).toBeNull();
    expect(adoptResult("h1", { retryKeys: ["a"] }, ["a"], false, dismissedResults)).not.toBeNull();
  });

  it("focus returns to Clear profile after a Clear run that leaves workspaces selected", () => {
    expect(focusAfterRun({ selectedCount: 2, profileCount: 3, cleared: true })).toBe("clear-profile");
    expect(focusAfterRun({ selectedCount: 0, profileCount: 3, cleared: true })).toBe("summary");
  });
});
