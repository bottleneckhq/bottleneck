import { DEFAULT_WORKFLOW_ID, uuidv7, type BoardLayout } from "#schema";
import { useMemo, useState } from "react";

import { allWorkflows } from "../../../shared/workflows";
import { BoardEditor } from "./BoardEditor";
import type { BoardState } from "./use-board";

/** What Edit board opens. */
export interface BoardEditorStart {
  columnId: string | null;
  workflowId: string;
  /** Starts a new workflow as a copy of `workflowId`. */
  create: boolean;
}

/** The workflow being edited. One that isn't saved yet carries the copy it starts from. */
interface Edited {
  id: string;
  columnId: string | null;
  copy: { name: string; layout: BoardLayout } | null;
}

/** Edits one workflow at a time. Switching to another starts over with its saved columns. */
export function WorkflowEditor({
  board,
  start,
  busy,
  onAssign,
  onDirtyChange,
  onClose,
}: {
  board: Pick<
    BoardState,
    | "layout"
    | "previous"
    | "problem"
    | "workflows"
    | "assignments"
    | "projects"
    | "projectGroups"
    | "tasks"
    | "projectWorkflows"
    | "saveLayout"
    | "deleteWorkflow"
  >;
  start: BoardEditorStart;
  busy: boolean;
  /** Opens where projects choose their workflow. */
  onAssign: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onClose: () => void;
}) {
  const workflows = allWorkflows(board);
  const find = (id: string) => workflows.find((item) => item.id === id) ?? workflows[0]!;

  function copyOf(id: string): Edited {
    const names = new Set(workflows.map(({ name }) => name.toLocaleLowerCase()));
    let name = "New workflow";
    for (let count = 2; names.has(name.toLocaleLowerCase()); count++)
      name = `New workflow ${count}`;
    return { id: uuidv7(), columnId: null, copy: { name, layout: find(id).layout } };
  }
  const [edited, setEdited] = useState<Edited>(() =>
    start.create
      ? copyOf(start.workflowId)
      : { id: start.workflowId, columnId: start.columnId, copy: null },
  );

  const { copy } = edited;
  const current = copy ? { id: edited.id, ...copy } : find(edited.id);
  const saved = board.workflows.find(({ id }) => id === current.id) ?? board;
  const { layout: defaultLayout, workflows: named, projectWorkflows } = board;
  const others = useMemo(
    () =>
      allWorkflows({ layout: defaultLayout, workflows: named }).filter(
        ({ id }) => id !== current.id,
      ),
    [defaultLayout, named, current.id],
  );
  const tasks = useMemo(
    () =>
      board.tasks.filter(
        ({ projectId }) => (projectWorkflows[projectId] ?? DEFAULT_WORKFLOW_ID) === current.id,
      ),
    [board.tasks, projectWorkflows, current.id],
  );

  async function save(layout: BoardLayout, moves: { from: string; to: string }[], name: string) {
    await board.saveLayout({
      layout,
      moves,
      ...(current.id !== DEFAULT_WORKFLOW_ID && { workflow: { id: current.id, name } }),
    });
    // Nothing uses a new workflow until the user picks it for a project or group.
    if (copy) onAssign();
  }

  return (
    <BoardEditor
      key={edited.id}
      layout={current.layout}
      previous={copy ? null : saved.previous}
      replaces={copy !== null || saved.problem !== null}
      tasks={tasks}
      initialColumnId={edited.columnId}
      busy={busy}
      workflow={{ id: current.id, name: current.name, isNew: copy !== null }}
      others={others}
      usedBy={
        copy
          ? []
          : [
              ...board.projectGroups
                .filter(({ id }) => board.assignments.groups[id] === current.id)
                .map(({ name }) => name),
              ...board.projects
                .filter(({ id }) => board.assignments.projects[id] === current.id)
                .map(({ name }) => name),
            ]
      }
      onOpen={(id) => setEdited({ id, columnId: null, copy: null })}
      onCreate={() => setEdited(copyOf(current.id))}
      onDelete={async () => {
        await board.deleteWorkflow(current.id);
        setEdited({ id: DEFAULT_WORKFLOW_ID, columnId: null, copy: null });
      }}
      onAssign={onAssign}
      onDirtyChange={onDirtyChange}
      onSave={save}
      onClose={onClose}
    />
  );
}
