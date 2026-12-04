import type { Group, WorkspaceRef } from "@getpaseo/plugin/client";
import { ALL_PROFILES, PINNED_WORKSPACES, RECENT_WORKSPACES, UNASSIGNED } from "../shared/profiles";

export function projectSections(
  projects: readonly Group<WorkspaceRef>[],
  assignments: readonly Group<WorkspaceRef>[],
  profiles: readonly { id: string; name: string }[],
  active: string,
  showUnassigned: boolean,
) {
  if (active === PINNED_WORKSPACES || active === RECENT_WORKSPACES) return [];
  const mixed = "__mixed__";
  const known = new Set(profiles.map(profile => profile.id));
  const assigned = new Map<string, string>();
  for (const group of assignments) {
    if (known.has(group.key)) {
      for (const workspace of group.items) assigned.set(workspace.key, group.key);
    }
  }

  const sections = [...profiles, { id: mixed, name: "Multiple profiles" }, { id: UNASSIGNED, name: "Unassigned" }]
    .map(({ id, name }) => ({ id, name, count: 0, groups: [] as Group<WorkspaceRef>[] }));
  const byId = new Map(sections.map(section => [section.id, section]));
  for (const project of projects) {
    const ids = new Set(project.items.map(workspace => assigned.get(workspace.key)));
    ids.delete(undefined);
    const first = ids.values().next().value;
    const id = ids.size > 1 ? mixed : first ?? UNASSIGNED;
    if (active !== ALL_PROFILES && !ids.has(active) && id !== active && !(id === UNASSIGNED && showUnassigned)) continue;
    const section = byId.get(id)!;
    section.groups.push(project);
    section.count += project.items.length;
  }
  return sections.filter(section => section.groups.length > 0);
}
