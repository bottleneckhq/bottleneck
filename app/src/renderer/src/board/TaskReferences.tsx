import { createContext, useContext, type ReactNode } from "react";

import { formatTaskReference, taskReferences } from "../../../shared/task-references";
import styles from "../App.module.css";

export type OpenTaskReference = (id: string) => void;
export const TaskReferenceNavigation = createContext<OpenTaskReference | undefined>(undefined);

export function taskReferenceLabel(id: string): string {
  // The UUID suffix is random in UUIDv7. This display number is never used for lookup.
  const number = 100_000 + (Number.parseInt(id.slice(-8), 16) % 900_000);
  return `Task ${number}`;
}

export function TaskReferenceText({ text }: { text: string }) {
  return linkTaskReferences(text, useContext(TaskReferenceNavigation));
}

export function linkTaskReferences(text: string, openTask?: OpenTaskReference): ReactNode {
  if (!openTask) return text;
  const references = taskReferences(text);
  if (references.length === 0) return text;

  const parts: ReactNode[] = [];
  let end = 0;
  for (const reference of references) {
    parts.push(
      text.slice(end, reference.index),
      <TaskReferenceLink key={reference.index} id={reference.id} openTask={openTask} />,
    );
    end = reference.index + reference.text.length;
  }
  parts.push(text.slice(end));
  return parts;
}

export function TaskReferenceLink({
  id,
  openTask,
  children,
}: {
  id: string;
  openTask: OpenTaskReference;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={styles.taskReferenceLink}
      title={`Open task ${formatTaskReference(id)}`}
      onClick={() => openTask(id)}
    >
      {children ?? taskReferenceLabel(id)}
    </button>
  );
}
