import { beforeEach, describe, expect, it } from "vitest";
import { assignProfileQueued, removeLabelQueued } from "../client/assign";
import {
  type BulkOutcome,
  type Item,
  type Target,
  buildSections,
  carriersOf,
  clearProject,
  currentProfileText,
  emptyPick,
  focusAfterRun,
  headerVisible,
  labelGroupKeys,
  labelsByWorkspace,
  labelsOnHost,
  onHost,
  openClearConfirm,
  pickKeys,
  pressTarget,
  profileDisappeared,
  profileDisplayNames,
  projectFullySelected,
  prunePick,
  pruneSelection,
  retryCount,
  retryFooter,
  retryKeysOf,
  runBulkAssign,
  selectProject,
  selectionAfterRun,
  summarizeBulk,
  toggleKey,
  toggleProject,
} from "../client/bulk-assign";
import {
  beginRemoval,
  getHostState,
  isProfileBusy,
  lock,
  profileStatus,
  publishProfiles,
  resetAssignState,
  tryBeginRun,
  withdrawProfiles,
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
  it("no workspace ends with two profile labels: the assignment replaces the previous one", async () => {
    const host = new FakeHost();
    const starts = [[], [L("home")], [L("home"), L("work")], [L("gone"), "keep"], [L("work")]];
    const items = starts.map((labels, i) => host.add(`w${i}`, labels));
    await run(host, items, assignTo("work"));
    for (const it of items) expect(profileLabelsOf(host.labels.get(it.key)!)).toEqual([L("work")]);
    expect(host.labels.get("w3")).toContain("keep");
  });
  it("assignmentPlan removes a stale removed-profile label", () => {
    expect(assignmentPlan([L("gone"), "x"], "work")).toEqual({ add: L("work"), remove: [L("gone")] });
  });
});

describe("failure handling, nothing is rolled back", () => {
  const labelsOf = (host: FakeHost, key: string) => profileLabelsOf(host.labels.get(key)!);
  const names = new Map([["home", "Home"], ["work", "Work"], ["travel", "Travel"]]);
  const nameOf = (id: string) => names.get(id) ?? id;

  it("reject-before on the add changes nothing and says so", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 0, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o).toMatchObject({ status: "failed", reason: "no change: boom 0" });
    expect(host.labels.get("a")).toEqual([L("home")]);
  });
  it("a lost acknowledgement on the only removal still counts as assigned", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.faults = [{ at: 1, mode: "reject-after" }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("assigned");
    expect(host.calls).toHaveLength(2);
    expect(host.labels.get("a")).toEqual([L("work")]);
  });
  it("assign Home to [Home, Work] with the Work removal rejected: no change", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    host.faults = [{ at: 0, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("home"));
    expect(o.reason).toBe("no change: boom 0");
    expect(sameSet(host.labels.get("a")!, [L("home"), L("work")])).toBe(true);
  });
  it("a partial failure reports the labels the workspace now has, writes nothing more, and a retry leaves one label", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    // add travel (0), remove home (1), remove work rejected (2).
    host.faults = [{ at: 2, mode: "reject-before" }];
    const [o] = await run(host, [a], assignTo("travel"), { nameOf });
    expect(o).toMatchObject({ status: "failed", reason: "now has Work, Travel; press again to fix" });
    expect(host.calls).toHaveLength(3);
    expect(labelsOf(host, "a")).toEqual([L("work"), L("travel")]);
    host.faults = [];
    const [retry] = await run(host, [a], assignTo("travel"), { nameOf });
    expect(retry.status).toBe("assigned");
    expect(labelsOf(host, "a")).toEqual([L("travel")]);
  });
  it("whatever fails, the outcome matches the host and one retry leaves exactly the target label", async () => {
    const starts = [[], [L("home")], [L("home"), L("work")], [L("gone")], [L("home"), L("work"), L("travel")]];
    const targets: Target[] = [assignTo("work"), assignTo("travel"), clear];
    for (const start of starts) {
      for (const target of targets) {
        for (const mode of ["reject-before", "reject-after"] as const) {
          for (let at = 0; at < 8; at++) {
            const host = new FakeHost();
            const a = host.add("a", start);
            host.faults = [{ at, mode }];
            const [o] = await run(host, [a], target);
            const want = target.kind === "assign" ? [L(target.id)] : [];
            const label = `${JSON.stringify(start)} ${JSON.stringify(target)} ${mode}@${at}`;
            const actual = labelsOf(host, "a");
            if (sameSet(actual, want)) {
              expect(o.status, label).toBe(sameSet(start, want) ? "unchanged" : "assigned");
            } else {
              expect(o.status, label).toBe("failed");
            }
            if (o.status === "failed") expect(o.reason, label).toMatch(/^(no change: .*|now has .*; press again to fix)$/);
            host.faults = [];
            const [retry] = await run(host, [a], target);
            expect(["assigned", "unchanged"], label).toContain(retry.status);
            expect(labelsOf(host, "a"), label).toEqual(want);
          }
        }
      }
    }
  });
  it("keeps existing membership when the host reuses a differently cased label", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const io = host.io();
    const write = io.write;
    io.write = (item, label, assigned) => write(item, label === L("work") ? "profile:Work" : label, assigned);
    const [result] = await run(host, [a], assignTo("work"), { io });
    expect(result.status).toBe("failed");
    expect(labelsOf(host, "a")).toEqual([L("home"), "profile:Work"]);
    expect(host.calls).toHaveLength(1);
  });

  it("an unreadable workspace after a failure: could not confirm, no further writes", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work")]);
    host.faults = [{ at: 2, mode: "reject-before" }];
    const io = host.io();
    const read = io.readLabels;
    let reads = 0;
    io.readLabels = async (it) => {
      if (++reads > 2) throw new Error("offline");
      return read(it);
    };
    const [o] = await run(host, [a], assignTo("travel"), { io });
    expect(o.reason).toBe("could not confirm the result; check this workspace and try again");
    expect(host.calls).toHaveLength(3);
  });
  it("a transient failure while verifying is retried once and then confirms", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    const io = host.io();
    const read = io.readLabels;
    let reads = 0;
    io.readLabels = async (it) => {
      reads++;
      if (reads === 3) throw new Error("offline");
      return read(it);
    };
    const [o] = await run(host, [a], assignTo("work"), { io });
    expect(o.status).toBe("assigned");
    expect(reads).toBe(4);
  });
  it("clear continues past a failed removal and reports the observed remainder", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home"), L("work"), L("travel")]);
    host.faults = [{ at: 1, mode: "reject-before" }];
    const [o] = await run(host, [a], clear);
    expect(host.calls).toHaveLength(3);
    expect(o.status).toBe("failed");
    expect(o.reason).toBe("now has work; press again to fix");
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
  it("falls back to unknown error for an empty message", async () => {
    const host = new FakeHost();
    const a = host.add("a", []);
    const io = host.io();
    io.write = async () => {
      throw new Error("");
    };
    const [o] = await run(host, [a], assignTo("work"), { io });
    expect(o.reason).toBe("no change: unknown error");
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
  it("a profile label another device adds after our write is reported, never claimed as success", async () => {
    const host = new FakeHost();
    const a = host.add("a", [L("home")]);
    host.externalWrites = [{ atCall: 0, fn: (h) => h.labels.set("a", [...h.labels.get("a")!, L("travel")]) }];
    const [o] = await run(host, [a], assignTo("work"));
    expect(o.status).toBe("failed");
    expect(o.reason).toMatch(/^now has .*; press again to fix$/);
    host.externalWrites = [];
    const [retry] = await run(host, [a], assignTo("work"));
    expect(retry.status).toBe("assigned");
    expect(profileLabelsOf(host.labels.get("a")!)).toEqual([L("work")]);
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

describe("messages", () => {
  const out = (key: string, status: BulkOutcome["status"], reason?: string, project = "P", title = key): BulkOutcome => ({
    key, title, projectTitle: project, status, reason,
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
    expect(partial.footer).toBeNull();
    const retrying = summarizeBulk([out("a", "assigned"), out("b", "failed", "x")], assignTo("work"), "Work", false, 1);
    expect(retrying.footer).toBe("1 failed workspace still selected. Choose a profile above to try again.");
    expect(retrying.footer).not.toMatch(/Work/);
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
  it("currentProfileText reads names, orphans and two labels", () => {
    const known = new Map([["home", "Home"], ["work", "Work"]]);
    expect(currentProfileText([L("home")], known)).toBe("Home");
    expect(currentProfileText([L("gone")], known)).toBe("No profile");
    expect(currentProfileText([], known)).toBe("No profile");
    expect(currentProfileText([L("home"), L("work")], known)).toBe("Home (2 labels)");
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


describe("registry, removal and screen decisions", () => {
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

  it("the selection after a run is the failures that are listed now, none when all succeeded", async () => {
    const host = new FakeHost();
    const items = ["a", "b", "c"].map((k) => host.add(k, []));
    const ok = await run(host, items, assignTo("work"));
    expect(selectionAfterRun("h1", ok, ["a", "b", "c"]).keys.size).toBe(0);
    for (const k of ["a", "b", "c"]) host.labels.set(k, []);
    host.faults = [{ at: host.calls.length + 1, mode: "reject-before" }];
    const partial = await run(host, items, assignTo("work"), { concurrency: 1 });
    expect(retryKeysOf(partial)).toEqual(["b"]);
    const picked = selectionAfterRun("h1", partial, ["a", "b", "c"]);
    expect([...picked.keys]).toEqual(["b"]);
    expect(picked.confirmClear).toBe(false);
  });

  it("a failed workspace that vanished during the run is not selected, and stays out when it returns", () => {
    const failed: BulkOutcome[] = [
      { key: "a", title: "a", projectTitle: "P", status: "failed", reason: "x" },
      { key: "b", title: "b", projectTitle: "P", status: "failed", reason: "x" },
    ];
    const picked = selectionAfterRun("h1", failed, ["a"]);
    expect([...picked.keys]).toEqual(["a"]);
    // The list changes again (b returns): the selection comes from itself, not from the result.
    expect([...prunePick(picked, "h1", ["a", "b"]).keys]).toEqual(["a"]);
  });

  it("the retry count and wording count only failed workspaces that are still selected", () => {
    const outcomes: BulkOutcome[] = [
      { key: "a", title: "a", projectTitle: "P", status: "failed", reason: "x" },
      { key: "b", title: "b", projectTitle: "P", status: "failed", reason: "x" },
      { key: "c", title: "c", projectTitle: "P", status: "assigned" },
    ];
    expect(retryCount(outcomes, new Set(["a", "b", "c"]))).toBe(2);
    expect(retryCount(outcomes, new Set(["a", "c"]))).toBe(1);
    expect(retryCount(outcomes, new Set(["c"]))).toBe(0);
    expect(retryFooter(2)).toBe("2 failed workspaces still selected. Choose a profile above to try again.");
    const footer = (selected: string[]) =>
      summarizeBulk(outcomes, assignTo("work"), "Work", false, retryCount(outcomes, new Set(selected))).footer;
    expect(footer(["a", "b"])).toBe(retryFooter(2));
    expect(footer(["a"])).toBe(retryFooter(1));
    expect(footer([])).toBeNull();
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

  it("pruning is permanent: a workspace that disappears and returns is not selected again", () => {
    const pick = openClearConfirm(pickKeys("h1", new Set(["a", "b"])), "h1", true);
    const pruned = prunePick(pick, "h1", ["b"]);
    expect([...pruned.keys]).toEqual(["b"]);
    expect(pruned.confirmClear).toBe(false);
    expect([...prunePick(pruned, "h1", ["a", "b"]).keys]).toEqual(["b"]);
    expect(prunePick(pick, "h1", ["a", "b"])).toBe(pick);
    expect(emptyPick("h1").keys.size).toBe(0);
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
    const end = beginRemoval("h1", "work")!;
    expect(beginRemoval("h1", "work")).toBeNull();
    expect(profileStatus("h1", "work")).toBe("removed");
    const blocked = (await run(host, [a], assignTo("work"), { io }))!;
    expect(blocked[0].reason).toBe("profile was removed");
    expect(host.calls).toHaveLength(0);
    await expect(assignProfileQueued("h1", "a", { setLabel: async () => undefined }, [], "work")).rejects.toThrow(/removed/);
    end();
    expect(profileStatus("h1", "work")).toBe("present");
    expect((await run(host, [a], assignTo("work"), { io }))![0].status).toBe("assigned");
  });

  it("cancels a queued assignment when removal finishes and Profiles closes", async () => {
    publishProfiles("h1", ["work"]);
    let release!: () => void;
    const blocker = lock("h1", "a", () => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();
    const assignment = assignProfileQueued("h1", "a", {
      setLabel: async () => { throw new Error("unexpected write"); },
      refresh: async () => ({ labels: [L("home")] }),
    }, [L("home")], "work");
    beginRemoval("h1", "work")!();
    withdrawProfiles("h1");
    release();
    await blocker;
    await expect(assignment).rejects.toThrow("profile was removed");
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

});
