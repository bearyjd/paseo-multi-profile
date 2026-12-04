import {
  type PluginClientContext,
  type PluginSidebarItemProps,
  type WorkspaceRef,
  useWorkspace,
  useWorkspaces,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect } from "react";
import { ManageScreen } from "./client/manage";
import { ProfileField } from "./client/new-workspace";
import { ProfileSidebarView } from "./client/sidebar-view";

function WorkspacePinButton({ client, reference }: {
  client: PluginClientContext;
  reference: WorkspaceRef;
}) {
  const pinned = useWorkspace(reference, (workspace) => workspace.pinnedAt !== null);
  useEffect(() => {
    if (pinned === null) return;
    const registration = client.addHeaderButton({
      id: "pin-workspace",
      workspaceId: reference.id,
      button: {
        title: pinned ? "Unpin workspace" : "Pin workspace",
        label: pinned ? "Unpin" : "Pin",
        icon: pinned ? "PinOff" : "Pin",
        behavior: {
          kind: "action",
          async onPress() {
            await client.paseo.workspaces.ref(reference).setPinned(!pinned);
          },
        },
      },
    });
    return () => registration.remove();
  }, [client, reference, pinned]);
  return null;
}

function ManageItem({ client, currentScreen, host, openScreen }: PluginSidebarItemProps & {
  client: PluginClientContext;
}) {
  const workspaces = useWorkspaces({ hosts: [host.id], where: (workspace) => !workspace.background });
  return (
    <>
      <SidebarRow
        icon="Users"
        label="Profiles"
        active={currentScreen?.screenId === "manage"}
        onPress={() => openScreen({ screenId: "manage" })}
      />
      {workspaces.map((reference) => (
        <WorkspacePinButton key={reference.key} client={client} reference={reference} />
      ))}
    </>
  );
}

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addScreen({ id: "manage", title: "Profiles", Component: ManageScreen }),
    client.addSidebarHeaderItem({
      id: "manage",
      title: "Profiles",
      Component: (props) => <ManageItem {...props} client={client} />,
    }),
    client.addSidebarView({
      id: "by-profile",
      title: "Workspaces by profile",
      description: "Group workspaces by profile and show one profile at a time.",
      Component: ProfileSidebarView,
    }),
    client.addNewWorkspaceItem({ id: "profile", Component: ProfileField }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
