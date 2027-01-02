import type { Task } from "#schema";
import { useContext, type ReactNode } from "react";

import {
  findReferences,
  formatReference,
  type Reference,
  type ReferenceKind,
} from "../../../shared/task-references";
import styles from "../App.module.css";
import { useTaskIdMenuProps } from "./TaskIdMenu";
import { customLabelAttribute, referenceAttribute } from "./copy-references";
import { ReferenceNavigation, useOpenInTab, type OpenReference } from "./open-reference";

const kindNames: Record<ReferenceKind, string> = { task: "Task", epic: "Epic" };

export function referenceLabel({ kind, id }: Reference): string {
  // The UUID suffix is random in UUIDv7. This display number is never used for lookup.
  const number = 100_000 + (Number.parseInt(id.slice(-8), 16) % 900_000);
  return `${kindNames[kind]} ${number}`;
}

export function ReferenceText({ text }: { text: string }) {
  return linkReferences(text, useContext(ReferenceNavigation));
}

/** Links to a task by its title. */
export function TaskLink({ task: { id, title } }: { task: Pick<Task, "id" | "title"> }) {
  const open = useContext(ReferenceNavigation);
  if (!open) return title;
  return (
    <ReferenceLink reference={{ kind: "task", id }} open={open}>
      {title}
    </ReferenceLink>
  );
}

export function linkReferences(text: string, open?: OpenReference): ReactNode {
  if (!open) return text;
  const references = findReferences(text);
  if (references.length === 0) return text;

  const parts: ReactNode[] = [];
  let end = 0;
  for (const { kind, id, index, text: source } of references) {
    parts.push(
      text.slice(end, index),
      <ReferenceLink key={index} reference={{ kind, id }} open={open} />,
    );
    end = index + source.length;
  }
  parts.push(text.slice(end));
  return parts;
}

export function ReferenceLink({
  reference,
  open,
  children,
}: {
  reference: Reference;
  open: OpenReference;
  children?: ReactNode;
}) {
  const menuProps = useTaskIdMenuProps(reference.kind);
  const openInTab = useOpenInTab();
  const source = formatReference(reference);
  const attributes = {
    [referenceAttribute]: source,
    [customLabelAttribute]: children === undefined ? undefined : "",
  };
  return (
    <button
      {...attributes}
      type="button"
      {...menuProps(reference.id)}
      className={styles.taskReferenceLink}
      title={`Open ${reference.kind} ${source}`}
      onClick={(event) => {
        if (!openInTab(event, reference)) open(reference);
      }}
    >
      {children ?? referenceLabel(reference)}
    </button>
  );
}
