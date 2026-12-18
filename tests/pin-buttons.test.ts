import { describe, expect, it, vi } from "vitest";
import { startPinButtons } from "../client/pin-buttons";
import { displayedHistory, mergeVisits, queueVisit } from "../client/visit-history";

const settle = () => new Promise<void>((resolve) => setTimeout(() => resolve(), 0));

function fake() {
  const live = new Map<string, string>();
  let observer: any;
  const release = vi.fn(async () => {});
  let secondPage = [{ id: "b", pinnedAt: "2026-01-01" }];
  const client: any = {
    addHeaderButton({ workspaceId, button }: any) {
      expect(live.has(workspaceId)).toBe(false);
      live.set(workspaceId, button.label);
      return { remove: () => live.delete(workspaceId) };
    },
    paseo: {
      workspaces: {
        list: vi.fn(async (options: any) =>
          options.subscribe
            ? { subscription: { release, subscribe: (o: any) => ((observer = o), () => {}) } }
            : { entries: secondPage, pageInfo: { nextCursor: null } },
        ),
      },
    },
  };
  const snapshot = (ids: string[], nextCursor: string | null) =>
    observer.snapshot({ entries: ids.map((id) => ({ id, pinnedAt: null })), pageInfo: { nextCursor } });
  const update = (payload: any) => observer.update({ type: "workspace_update", payload });
  return { client, live, release, snapshot, update };
}

describe("header pin buttons", () => {
  it("covers every page, follows updates and cleans up", async () => {
    const host = fake();
    const stop = startPinButtons(host.client);
    await settle();
    host.snapshot(["a"], "next");
    await settle();
    expect(Object.fromEntries(host.live)).toEqual({ a: "Pin", b: "Unpin" });
    host.update({ kind: "upsert", workspace: { id: "a", pinnedAt: "2026-01-02" } });
    host.update({ kind: "remove", id: "b" });
    expect(Object.fromEntries(host.live)).toEqual({ a: "Unpin" });
    stop();
    expect(host.live.size).toBe(0);
    expect(host.release).toHaveBeenCalled();
  });

  it("does not let a late page undo a newer update", async () => {
    const host = fake();
    startPinButtons(host.client);
    await settle();
    host.snapshot(["a"], "next");
    host.update({ kind: "remove", id: "b" });
    await settle();
    expect([...host.live.keys()]).toEqual(["a"]);
  });

  it("drops workspaces missing from the snapshot after a reconnect", async () => {
    const host = fake();
    startPinButtons(host.client);
    await settle();
    host.snapshot(["a", "c"], null);
    host.snapshot(["c"], null);
    await settle();
    expect([...host.live.keys()]).toEqual(["c"]);
  });
});

describe("header pin button recovery", () => {
  it.each([0, 1, 2, 5])(
    "ignores a stale page failure when a replacement snapshot arrives %i microtask turns later",
    async (turns) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const host = fake();
        const list = host.client.paseo.workspaces.list;
        const working = list.getMockImplementation()!;
        let rejectPage: (reason: unknown) => void = () => {};
        list.mockImplementation((options: any) =>
          options.subscribe ? working(options) : new Promise((_, reject) => (rejectPage = reject)),
        );
        startPinButtons(host.client);
        await settle();
        host.snapshot(["a"], "next");
        await settle();
        rejectPage(new Error("timeout"));
        for (let i = 0; i < turns; i++) await Promise.resolve();
        host.snapshot(["a", "c"], null);
        await settle();
        if (turns === 0) {
          // The replacement arrived before the failure was handled: the failure is stale.
          expect([...host.live.keys()].sort()).toEqual(["a", "c"]);
          expect(host.release).not.toHaveBeenCalled();
          expect(error).not.toHaveBeenCalled();
        } else if (host.release.mock.calls.length > 0) {
          // The failure was the live one and was handled first, so a restart is right. What must never
          // happen is the replacement being applied and then released along with its subscription.
          expect(host.live.has("c")).toBe(false);
          expect(error).toHaveBeenCalled();
        } else {
          // No restart: then the replacement snapshot must have been applied, not silently dropped.
          expect([...host.live.keys()].sort()).toEqual(["a", "c"]);
        }
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it("ignores a page failure that surfaces after a replacement snapshot was applied", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const host = fake();
      const list = host.client.paseo.workspaces.list;
      const working = list.getMockImplementation()!;
      let rejectPage: (reason: unknown) => void = () => {};
      list.mockImplementation((options: any) =>
        options.subscribe ? working(options) : new Promise((_, reject) => (rejectPage = reject)),
      );
      startPinButtons(host.client);
      await settle();
      host.snapshot(["a"], "next");
      await settle();
      // The replacement arrives in the same turn as the rejection, before the outer catch runs.
      rejectPage(new Error("timeout"));
      host.snapshot(["a", "c"], null);
      await settle();
      expect([...host.live.keys()].sort()).toEqual(["a", "c"]);
      expect(host.release).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("ignores the failure of a page request that a newer snapshot replaced", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const host = fake();
      const list = host.client.paseo.workspaces.list;
      const working = list.getMockImplementation()!;
      let rejectPage: ((reason: unknown) => void) | null = null;
      let pageRequests = 0;
      list.mockImplementation((options: any) =>
        options.subscribe
          ? working(options)
          : new Promise((_, reject) => {
              pageRequests++;
              rejectPage = reject;
            }),
      );
      startPinButtons(host.client);
      await settle();
      host.snapshot(["a"], "next");
      await settle();
      host.snapshot(["a", "c"], null);
      await settle();
      expect(pageRequests).toBeGreaterThan(0);
      expect(rejectPage).not.toBeNull();
      rejectPage!(new Error("timeout"));
      await settle();
      expect([...host.live.keys()].sort()).toEqual(["a", "c"]);
      expect(host.release).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each(["subscribe", "page"])("starts over after a failed %s request", async (failure) => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const host = fake();
      const list = host.client.paseo.workspaces.list;
      const working = list.getMockImplementation()!;
      let fail = true;
      list.mockImplementation(async (options: any) => {
        if (fail && (failure === "subscribe") === !!options.subscribe) {
          fail = false;
          throw new Error("timeout");
        }
        return working(options);
      });
      const stop = startPinButtons(host.client);
      await vi.advanceTimersByTimeAsync(0);
      if (failure === "page") host.snapshot(["a"], "next");
      await vi.advanceTimersByTimeAsync(5000);
      host.snapshot(["a"], "next");
      await vi.advanceTimersByTimeAsync(0);
      expect([...host.live.keys()].sort()).toEqual(["a", "b"]);
      stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });
});

describe("visit history", () => {
  it("keeps every unsaved visit and the newest time", () => {
    expect(mergeVisits({ a: 5 }, [["a", 3], ["b", 7], ["c", 8]])).toEqual({ c: 8, b: 7, a: 5 });
  });

  it("shows a visit that cannot be saved yet when the saved history is unreadable", () => {
    const visits = [["fresh", 9]] as const;
    expect(displayedHistory({ status: "error" }, visits)).toEqual({ fresh: 9 });
    expect(displayedHistory({ status: "invalid" }, visits)).toEqual({ fresh: 9 });
    expect(displayedHistory({ status: "ready", values: { openedAt: { old: 1 } } }, visits)).toEqual({ fresh: 9, old: 1 });
  });

  it("bounds the queue of unsaved visits to the newest", () => {
    const queue = new Map<string, number>();
    for (let i = 0; i < 1000; i++) queueVisit(queue, `w${i}`, i);
    expect(queue.size).toBeLessThanOrEqual(100);
    expect(queue.get("w999")).toBe(999);
    expect(queue.has("w0")).toBe(false);
    queueVisit(queue, "w950", 5000);
    expect(queue.get("w950")).toBe(5000);
  });

  it("is bounded", () => {
    const visits = Array.from({ length: 150 }, (_, i) => [`w${i}`, i] as const);
    const merged = mergeVisits({}, visits);
    expect(Object.keys(merged)).toHaveLength(100);
    expect(merged.w149).toBe(149);
    expect(merged.w0).toBeUndefined();
  });
});

describe("visit queue ties", () => {
  it("keeps the later arrival when 101 visits share one time", () => {
    const queue = new Map<string, number>();
    for (let i = 0; i < 101; i++) queueVisit(queue, `w${i}`, 5);
    expect(queue.size).toBe(100);
    expect(queue.has("w100")).toBe(true);
    expect(queue.has("w0")).toBe(false);
  });
});

describe("visit ties against the saved history", () => {
  it("keeps a new visit that ties with 100 saved ones", () => {
    const saved = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`s${i}`, 5]));
    const merged = mergeVisits(saved, [["fresh", 5]]);
    expect(Object.keys(merged)).toHaveLength(100);
    expect(merged.fresh).toBe(5);
  });
});

describe("visit order across merges", () => {
  it("keeps the later arrival when an existing key is visited again at the same time", () => {
    const saved: Record<string, number> = { A: 1 };
    for (let i = 0; i < 99; i++) saved[`o${i}`] = 5;
    const merged = mergeVisits(saved, [["B", 5], ["A", 5]]);
    expect(Object.keys(merged)).toHaveLength(100);
    expect(merged.A).toBe(5);
    expect(merged.B).toBe(5);
    expect(merged.o0).toBeUndefined();
  });

  it("merging a result again keeps the newest equal-time visit", () => {
    const first = mergeVisits({}, Array.from({ length: 100 }, (_, i) => [`w${i}`, 5] as const));
    const second = mergeVisits(first, [["fresh", 5]]);
    expect(second.fresh).toBe(5);
    expect(second.w99).toBe(5);
    expect(second.w0).toBeUndefined();
  });
});
