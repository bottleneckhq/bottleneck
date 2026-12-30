import { GENERAL_PROJECT_ID, uuidv7, type Project, type Task } from "#schema";
import {
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type Ref,
} from "react";

import styles from "../App.module.css";
import { ChevronIcon, FolderIcon, GeneralIcon, TrashIcon } from "./icons";
import { moveToGroup, type ProjectGroup } from "../../../shared/project-groups";
import { isPlain } from "./shortcuts";
import { useProjectDrag } from "./use-project-drag";

const allProjectsLabel = "All projects";

/** Projects whose name contains the text: name prefixes first, then word prefixes, then the rest. */
function matchProjects(projects: Project[], text: string): Project[] {
  if (!text) return projects;
  const rank = (project: Project) => {
    const name = project.name.toLocaleLowerCase();
    if (name.startsWith(text)) return 0;
    if (name.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(text))) return 1;
    return name.includes(text) ? 2 : -1;
  };
  return projects
    .map((project) => ({ project, rank: rank(project) }))
    .filter(({ rank }) => rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map(({ project }) => project);
}

interface Section {
  group: ProjectGroup;
  projects: Project[];
  expanded: boolean;
}

/** Each group with its projects that still exist, and the projects in no group. */
function groupProjects(
  projects: Project[],
  groups: readonly ProjectGroup[],
  expanded: ReadonlySet<string>,
): { sections: Section[]; ungrouped: Project[] } {
  const grouped = new Set(groups.flatMap((group) => group.projectIds));
  return {
    sections: groups.map((group) => ({
      group,
      projects: projects.filter((project) => group.projectIds.includes(project.id)),
      expanded: expanded.has(group.id),
    })),
    ungrouped: projects.filter((project) => !grouped.has(project.id)),
  };
}

/** Search results in order: projects and groups matching by name, then those groups' other projects. */
function searchFilter(projects: Project[], groups: readonly ProjectGroup[], text: string) {
  const named = matchProjects(projects, text);
  const matchedGroups = groups.filter((group) => group.name.toLocaleLowerCase().includes(text));
  const inGroup = new Set(matchedGroups.flatMap((group) => group.projectIds));
  return {
    named,
    matchedGroups,
    members: projects.filter((project) => inGroup.has(project.id) && !named.includes(project)),
  };
}

/** Ids of the unfiltered menu's rows in order: All projects, groups and their projects, the rest. */
function menuOptions(
  projects: Project[],
  groups: readonly ProjectGroup[],
  expanded: ReadonlySet<string>,
): string[] {
  const { sections, ungrouped } = groupProjects(projects, groups, expanded);
  return [
    "",
    ...sections.flatMap((section) => [
      section.group.id,
      ...(section.expanded ? section.projects.map((project) => project.id) : []),
    ]),
    ...ungrouped.map((project) => project.id),
  ];
}

export interface ProjectFilterHandle {
  open(): void;
}

/**
 * The project filter: a title bar button that opens a searchable list of projects.
 * The button is only a folder icon until a project or group is selected.
 * Projects can be dragged into groups. Selecting a group filters to its projects and expands it.
 */
export function ProjectFilter({
  ref,
  projects,
  groups,
  tasks,
  value,
  disabled,
  createDisabled,
  onChange,
  onCreateProject,
  onGroupsChange,
}: {
  ref?: Ref<ProjectFilterHandle>;
  projects: Project[];
  groups: ProjectGroup[];
  tasks: Task[];
  /** The selected project's or group's id; empty for all projects. */
  value: string;
  disabled: boolean;
  createDisabled: boolean;
  onChange: (id: string) => void;
  /** Opens the new project dialog. */
  onCreateProject: () => void;
  /** Saves the groups and returns whether that succeeded. */
  onGroupsChange: (groups: ProjectGroup[]) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  /** The new group's name while it is being typed. */
  const [groupName, setGroupName] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selected =
    projects.find((project) => project.id === value) ?? groups.find((group) => group.id === value);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    // Clicks inside a mod's frame never reach this document; they only blur the window.
    const closeOnBlur = () => setOpen(false);
    document.addEventListener("mousedown", close);
    window.addEventListener("blur", closeOnBlur);
    return () => {
      document.removeEventListener("mousedown", close);
      window.removeEventListener("blur", closeOnBlur);
    };
  }, [open]);
  const text = query.trim().toLocaleLowerCase();
  const showAllProjects = allProjectsLabel.toLocaleLowerCase().startsWith(text);
  const { sections, ungrouped } = groupProjects(projects, text ? [] : groups, expanded);
  const found = text ? searchFilter(projects, groups, text) : null;
  const options = found
    ? [
        ...(showAllProjects ? [""] : []),
        ...[...found.named, ...found.matchedGroups, ...found.members].map(({ id }) => id),
      ]
    : menuOptions(projects, groups, expanded);
  const highlighted = Math.min(highlight, options.length - 1);
  useEffect(() => {
    if (!open) return;
    list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, highlighted, query]);
  const {
    drag,
    cancel: cancelDrag,
    handlers: dragHandlers,
  } = useProjectDrag(
    list,
    sections.length > 0,
    (projectId, groupId) => void onGroupsChange(moveToGroup(groups, projectId, groupId)),
  );
  useEffect(() => {
    if (!open) cancelDrag();
  }, [open, cancelDrag]);
  const draggedProject = projects.find((project) => project.id === drag?.projectId);
  const rootBounds = drag && root.current?.getBoundingClientRect();
  const show = () => {
    if (open) {
      search.current?.focus();
      return;
    }
    // Expands the selected group, or the selected project's group so its row is visible.
    const group = groups.find(({ id, projectIds }) => id === value || projectIds.includes(value));
    const nextExpanded = group ? new Set(expanded).add(group.id) : expanded;
    setExpanded(nextExpanded);
    setQuery("");
    setGroupName(null);
    setHighlight(Math.max(0, menuOptions(projects, groups, nextExpanded).indexOf(value)));
    setOpen(true);
  };
  useImperativeHandle(ref, () => ({ open: show }));
  const choose = (id: string) => {
    setOpen(false);
    onChange(id);
  };
  /** Filters to a group and expands it, keeping the menu open. Repeating it collapses the group. */
  const selectGroup = (id: string) => {
    const next = new Set(expanded);
    if (value !== id || !next.delete(id)) next.add(id);
    setExpanded(next);
    onChange(id);
  };
  const createGroup = async () => {
    const name = groupName?.trim();
    if (!name) return;
    const group: ProjectGroup = { id: uuidv7(), name, projectIds: [] };
    const next = [...groups, group];
    if (!(await onGroupsChange(next))) return;
    const nextExpanded = new Set(expanded).add(group.id);
    setExpanded(nextExpanded);
    setGroupName(null);
    setQuery("");
    setHighlight(menuOptions(projects, next, nextExpanded).indexOf(group.id));
    search.current?.focus();
  };
  const optionProps = (id: string, activate = () => choose(id)) => {
    const index = options.indexOf(id);
    return {
      id: `${listId}-${index}`,
      type: "button" as const,
      role: "option",
      tabIndex: -1,
      "aria-selected": value === id,
      "data-highlighted": index === highlighted,
      className: styles.menuItem,
      // Keeps focus in the search field.
      onMouseDown: (event: ReactMouseEvent) => event.preventDefault(),
      onMouseMove: () => setHighlight(index),
      onClick: activate,
    };
  };
  const openCount = (id: string) =>
    tasks.filter((task) => task.projectId === id && task.status !== "done").length;
  const projectOption = (project: Project) => (
    <button
      key={project.id}
      {...optionProps(project.id)}
      data-project-id={project.id}
      data-dragging={drag?.projectId === project.id}
    >
      <span className={styles.menuLabel}>
        {project.id === GENERAL_PROJECT_ID && <GeneralIcon />}
        {project.name}
      </span>
      <span className={styles.menuCount}>{openCount(project.id)}</span>
    </button>
  );
  const groupCount = (group: ProjectGroup) =>
    group.projectIds.reduce((total, id) => total + openCount(id), 0);
  const trashButton = (label: string, next: () => ProjectGroup[]) => (
    <button
      type="button"
      className={styles.menuTrash}
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        void onGroupsChange(next());
        search.current?.focus();
      }}
    >
      <TrashIcon />
    </button>
  );
  return (
    <div
      className={styles.menuRoot}
      ref={root}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open && !event.nativeEvent.isComposing) {
          event.preventDefault();
          if (cancelDrag()) return;
          setOpen(false);
          if (event.target instanceof HTMLElement) event.target.blur();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className={selected ? styles.filterButton : styles.iconButton}
        aria-label={selected ? undefined : "Filter by project"}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-keyshortcuts="P"
        title="Filter by project (P)"
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
      >
        {selected?.id === GENERAL_PROJECT_ID ? <GeneralIcon /> : <FolderIcon />}
        {selected && (
          <>
            <span className={styles.filterLabel}>{selected.name}</span>
            <ChevronIcon />
          </>
        )}
      </button>
      {open && (
        <div className={styles.menu} data-browser-overlay="">
          <input
            ref={search}
            className={styles.menuSearch}
            role="combobox"
            aria-label="Find a project"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={options.length > 0 ? `${listId}-${highlighted}` : undefined}
            placeholder="Find a project…"
            autoComplete="off"
            spellCheck={false}
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !isPlain(event.nativeEvent)) return;
              if (event.key === "Backspace" && query === "") {
                event.preventDefault();
                setHighlight(0);
              } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (options.length === 0) return;
                const step = event.key === "ArrowDown" ? 1 : -1;
                setHighlight((highlighted + step + options.length) % options.length);
              } else if (event.key === "Enter") {
                event.preventDefault();
                const id = options[highlighted];
                if (id === undefined) return;
                if (sections.some(({ group }) => group.id === id)) {
                  selectGroup(id);
                  return;
                }
                choose(id);
                button.current?.focus();
              }
            }}
          />
          <div
            id={listId}
            ref={list}
            className={styles.menuList}
            role="listbox"
            aria-label="Filter by project"
            {...dragHandlers}
          >
            {showAllProjects && (
              <button {...optionProps("")}>
                <span>{allProjectsLabel}</span>
                <span className={styles.menuCount}>{tasks.length}</span>
              </button>
            )}
            {!text && projects.length > 0 && (
              <hr className={styles.menuDivider} aria-hidden="true" />
            )}
            {sections.map(({ group, projects: members, expanded: isExpanded }) => (
              <div
                key={group.id}
                className={styles.menuGroup}
                role="group"
                aria-label={group.name}
                data-group-id={group.id}
                data-drop-target={drag?.groupId === group.id}
              >
                <div className={styles.menuRow} role="none">
                  <button
                    {...optionProps(group.id, () => selectGroup(group.id))}
                    aria-expanded={isExpanded}
                  >
                    <span className={styles.menuLabel}>
                      <FolderIcon />
                      {group.name}
                    </span>
                    <span className={styles.menuCount}>
                      {groupCount(group)}
                      <ChevronIcon />
                    </span>
                  </button>
                  {members.length === 0 &&
                    trashButton(`Delete ${group.name}`, () =>
                      groups.filter(({ id }) => id !== group.id),
                    )}
                </div>
                {isExpanded &&
                  members.map((project) => (
                    <div
                      key={project.id}
                      className={`${styles.menuRow} ${styles.menuGrouped}`}
                      role="none"
                    >
                      {projectOption(project)}
                      {trashButton(`Remove ${project.name} from ${group.name}`, () =>
                        moveToGroup(groups, project.id, null),
                      )}
                    </div>
                  ))}
                {isExpanded && members.length === 0 && (
                  <p className={`${styles.menuEmpty} ${styles.menuGrouped}`}>Drag projects here</p>
                )}
              </div>
            ))}
            {(found?.named ?? ungrouped).map(projectOption)}
            {found?.matchedGroups.map((group) => (
              <button key={group.id} {...optionProps(group.id)}>
                <span className={styles.menuLabel}>
                  <FolderIcon />
                  {group.name}
                </span>
                <span className={styles.menuCount}>{groupCount(group)}</span>
              </button>
            ))}
            {found?.members.map(projectOption)}
          </div>
          {options.length === 0 && (
            <p className={styles.menuEmpty} role="status">
              No matching projects or groups
            </p>
          )}
          <div className={styles.menuFooter}>
            <button
              type="button"
              className={`${styles.menuItem} ${styles.menuCreate}`}
              title="New project (⌘P)"
              disabled={createDisabled}
              onClick={() => {
                setOpen(false);
                onCreateProject();
              }}
            >
              + Create project
            </button>
            {groupName === null ? (
              <button
                type="button"
                className={`${styles.menuItem} ${styles.menuCreate}`}
                onClick={() => setGroupName("")}
              >
                + Create group
              </button>
            ) : (
              <input
                className={styles.menuSearch}
                aria-label="Group name"
                placeholder="Group name"
                autoComplete="off"
                spellCheck={false}
                autoFocus
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void createGroup();
                  } else if (event.key === "Escape") {
                    // Leaves the menu open; its own Escape handler would close it.
                    event.preventDefault();
                    event.stopPropagation();
                    setGroupName(null);
                    search.current?.focus();
                  }
                }}
              />
            )}
          </div>
        </div>
      )}
      {open && drag && draggedProject && rootBounds && (
        <div
          className={styles.menuDragLabel}
          style={{ left: drag.x - rootBounds.left + 10, top: drag.y - rootBounds.top + 10 }}
          aria-hidden="true"
        >
          {draggedProject.name}
        </div>
      )}
    </div>
  );
}
