import type { PluginClientContext } from "@getpaseo/plugin/client";

/** The largest page the host serves. */
const PAGE = 200;
const RETRY_MS = 5000;

type Entry = { id: string; pinnedAt?: string | null };
type Button = { pinned: boolean; remove(): unknown };

/**
 * Keeps a pin button in every foreground workspace header. It runs from the plugin entry rather
 * than from a component, so hiding a sidebar item or switching sidebar views leaves it in place.
 */
export function startPinButtons(client: PluginClientContext): () => void {
  const buttons = new Map<string, Button>();
  /** Ids updated while later pages load; those pages are older than the update. */
  let touched = new Set<string>();
  /** True while pages of a snapshot load; only then must updates be remembered. */
  let loading = false;
  let generation = 0;
  let stopped = false;

  const drop = (id: string) => {
    buttons.get(id)?.remove();
    buttons.delete(id);
  };

  const apply = ({ id, pinnedAt }: Entry) => {
    const pinned = !!pinnedAt;
    if (buttons.get(id)?.pinned === pinned) return;
    drop(id);
    const registration = client.addHeaderButton({
      id: "pin-workspace",
      workspaceId: id,
      button: {
        title: pinned ? "Unpin workspace" : "Pin workspace",
        label: pinned ? "Unpin" : "Pin",
        icon: pinned ? "PinOff" : "Pin",
        behavior: {
          kind: "action",
          async onPress() {
            await client.paseo.workspaces.ref(id).setPinned(!pinned);
          },
        },
      },
    });
    buttons.set(id, { pinned, remove: () => registration.remove() });
  };

  /** A snapshot is the first page, delivered again after every reconnect. */
  async function load(
    first: { entries: Entry[]; pageInfo: { nextCursor: string | null } },
    onError: (error: unknown) => void,
  ) {
    const current = ++generation;
    try {
      await loadPages(first, current);
    } catch (error) {
      // A newer snapshot replaced this one while its page request was failing: not news about the
      // subscription. Decided and reported in this same step, so no replacement can slip in between.
      if (!stopped && current === generation) onError(error);
    } finally {
      if (current === generation) {
        loading = false;
        touched = new Set();
      }
    }
  }

  async function loadPages(first: { entries: Entry[]; pageInfo: { nextCursor: string | null } }, current: number) {
    touched = new Set();
    loading = true;
    const seen = new Set<string>();
    let page = first;
    for (;;) {
      for (const entry of page.entries) {
        seen.add(entry.id);
        if (!touched.has(entry.id)) apply(entry);
      }
      const cursor = page.pageInfo.nextCursor;
      if (!cursor) break;
      try {
        page = await client.paseo.workspaces.list({ page: { limit: PAGE, cursor } });
      } catch (error) {
        // A newer snapshot has replaced this one; its failure is no news about the live subscription.
        if (stopped || current !== generation) return;
        throw error;
      }
      if (stopped || current !== generation) return;
    }
    for (const id of [...buttons.keys()]) {
      if (!seen.has(id) && !touched.has(id)) drop(id);
    }
  }

  let release = () => {};
  let retry: ReturnType<typeof setTimeout> | null = null;
  /** Bumped on every restart, so callbacks of an abandoned subscription are ignored. */
  let attempt = 0;

  /** Starts over after a delay. Buttons stay meanwhile; the new snapshot reconciles them. */
  function restart(error: unknown) {
    console.error("Pin buttons could not follow workspaces; retrying", error);
    if (stopped || retry) return;
    attempt++;
    generation++;
    loading = false;
    touched = new Set();
    release();
    release = () => {};
    retry = setTimeout(() => {
      retry = null;
      connect();
    }, RETRY_MS);
  }

  function connect() {
    const current = ++attempt;
    const stale = () => stopped || current !== attempt;
    const failed = (error: unknown) => {
      if (!stale()) restart(error);
    };
    void client.paseo.workspaces
      .list({ subscribe: {}, page: { limit: PAGE } })
      .then(({ subscription }) => {
        const close = () =>
          void subscription.release().catch((error) => console.error("Pin buttons could not unsubscribe", error));
        if (stale()) return close();
        let unsubscribe = () => {};
        release = () => {
          unsubscribe();
          close();
        };
        unsubscribe = subscription.subscribe({
          snapshot: (snapshot) => {
            if (!stale()) void load(snapshot, failed);
          },
          update: (message) => {
            if (stale() || message.type !== "workspace_update") return;
            const update = message.payload;
            const id = update.kind === "upsert" ? update.workspace.id : update.id;
            if (loading) touched.add(id);
            if (update.kind === "upsert") apply(update.workspace);
            else drop(id);
          },
          error: failed,
        });
      })
      .catch(failed);
  }

  connect();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    release();
    for (const id of [...buttons.keys()]) drop(id);
  };
}
