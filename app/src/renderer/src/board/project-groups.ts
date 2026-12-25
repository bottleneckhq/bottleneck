/** A named folder of projects in the project filter. A project is in at most one group. */
export interface ProjectGroup {
  id: string;
  name: string;
  projectIds: string[];
}

export const projectGroupsSetting = {
  scope: "app",
  projectId: null,
  key: "ui.projectGroups",
} as const;

/** Settings values are JSON; skip malformed groups and repeated projects. */
export function readProjectGroups(value: unknown): ProjectGroup[] {
  const saved = fields(value)["groups"];
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  const unseen = (id: unknown): id is string => {
    if (typeof id !== "string" || seen.has(id)) return false;
    seen.add(id);
    return true;
  };
  return saved.flatMap((item) => {
    const { id, name, projectIds } = fields(item);
    if (typeof name !== "string" || !name.trim() || !unseen(id)) return [];
    return [{ id, name, projectIds: Array.isArray(projectIds) ? projectIds.filter(unseen) : [] }];
  });
}

export function projectGroupsValue(groups: readonly ProjectGroup[]) {
  return { groups: groups.map(({ id, name, projectIds }) => ({ id, name, projectIds })) };
}

/** Moves a project into a group, or out of every group when `groupId` is null. */
export function moveToGroup(
  groups: readonly ProjectGroup[],
  projectId: string,
  groupId: string | null,
): ProjectGroup[] {
  return groups.map((group) => {
    const projectIds = group.projectIds.filter((id) => id !== projectId);
    return { ...group, projectIds: group.id === groupId ? [...projectIds, projectId] : projectIds };
  });
}

function fields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
