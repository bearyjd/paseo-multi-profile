import type { PluginClientContext } from "@getpaseo/plugin/client";

/** The largest page the host serves. */
const PAGE = 200;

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
  async function load(first: { entries: Entry[]; pageInfo: { nextCursor: string | null } }) {
    const current = ++generation;
    touched = new Set();
    const seen = new Set<string>();
    let page = first;
    for (;;) {
      for (const entry of page.entries) {
        seen.add(entry.id);
        if (!touched.has(entry.id)) apply(entry);
      }
      const cursor = page.pageInfo.nextCursor;
      if (!cursor) break;
      page = await client.paseo.workspaces.list({ page: { limit: PAGE, cursor } });
      if (stopped || current !== generation) return;
    }
    for (const id of [...buttons.keys()]) {
      if (!seen.has(id) && !touched.has(id)) drop(id);
    }
  }

  const report = (error: unknown) => console.error("Pin buttons could not follow workspaces", error);

  let release = () => {};
  void client.paseo.workspaces
    .list({ subscribe: {}, page: { limit: PAGE } })
    .then(({ subscription }) => {
      const close = () => void subscription.release().catch(report);
      if (stopped) return close();
      const unsubscribe = subscription.subscribe({
        snapshot: (snapshot) => void load(snapshot).catch(report),
        update: (message) => {
          if (stopped || message.type !== "workspace_update") return;
          const update = message.payload;
          const id = update.kind === "upsert" ? update.workspace.id : update.id;
          touched.add(id);
          if (update.kind === "upsert") apply(update.workspace);
          else drop(id);
        },
        error: report,
      });
      release = () => {
        unsubscribe();
        close();
      };
    })
    .catch(report);

  return () => {
    stopped = true;
    release();
    for (const id of [...buttons.keys()]) drop(id);
  };
}
