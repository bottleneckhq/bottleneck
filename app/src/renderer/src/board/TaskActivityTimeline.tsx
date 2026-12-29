import type { Event } from "#schema";
import type { ReactNode } from "react";

import styles from "../App.module.css";
import {
  workedFor,
  type ActivityStep,
  type TaskActivityRow,
  messageSender,
} from "./activity-events";
import { CommentCards, eventComments } from "./DiffComments";
import { Markdown } from "./Markdown";
import { ReferenceText } from "./TaskReferences";

export function TaskActivityTimeline({
  rows,
  originalPrompt,
  imagesFor,
  openFile,
  compacting = false,
}: {
  rows: readonly TaskActivityRow[];
  originalPrompt: string | null;
  imagesFor: (eventId: string | null) => ReactNode;
  openFile: (href: string) => void;
  /** Shows a live row until the provider confirms compaction. */
  compacting?: boolean;
}) {
  return (
    <ol className={styles.feedList}>
      {originalPrompt !== null && (
        <li className={styles.feedUser}>
          <p>
            <strong>You: </strong>
            <ReferenceText text={originalPrompt} />
          </p>
          {imagesFor(null)}
        </li>
      )}
      {rows.map((row) => {
        if (row.type !== "work")
          return (
            <ActivityStepRow key={stepKey(row)} step={row} openFile={openFile}>
              {row.type === "event" && row.event.kind === "user.message" && imagesFor(row.event.id)}
            </ActivityStepRow>
          );

        const finishedAt = new Date(row.finishedAt);
        const label = (
          <>
            {workedFor(row.durationMs)}
            {" • "}
            <time dateTime={finishedAt.toISOString()}>
              {finishedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </time>
          </>
        );
        return (
          <li key={`work-${row.exit.id}`} className={styles.feedSystem}>
            {row.steps.length === 0 ? (
              <p>{label}</p>
            ) : (
              <details className={styles.activityDisclosure}>
                <summary>{label}</summary>
                <ol className={styles.feedList}>
                  {row.steps.map((step) => (
                    <ActivityStepRow key={stepKey(step)} step={step} openFile={openFile} />
                  ))}
                </ol>
              </details>
            )}
          </li>
        );
      })}
      {compacting && (
        <li className={styles.feedSystem}>
          <p role="status">Context compacting…</p>
        </li>
      )}
    </ol>
  );
}

function stepKey(step: ActivityStep): string {
  return step.type === "event" ? step.event.id : step.events[0].id;
}

function ActivityStepRow({
  step,
  openFile,
  children,
}: {
  step: ActivityStep;
  openFile: (href: string) => void;
  children?: ReactNode;
}) {
  if (step.type === "event")
    return (
      <ActivityEvent event={step.event} openFile={openFile}>
        {children}
      </ActivityEvent>
    );

  const count = step.events.length;
  return (
    <li>
      <details className={styles.activityDisclosure}>
        <summary>
          Ran {count} {count === 1 ? "command" : "commands"}
        </summary>
        <ol className={styles.feedList}>
          {step.events.map((event) => {
            const command = event.message?.replace(/^Running: /, "") || "Command";
            return (
              <li key={event.id} className={styles.feedTool}>
                <p title={command}>{command}</p>
              </li>
            );
          })}
        </ol>
      </details>
    </li>
  );
}

function ActivityEvent({
  event,
  openFile,
  children,
}: {
  event: Event;
  openFile: (href: string) => void;
  children?: ReactNode;
}) {
  const fromUser = event.kind === "user.message" || event.kind === "user.answer";
  return (
    <li className={eventStyle(event.kind)}>
      {isResponse(event.kind) && event.message ? (
        <div className={styles.markdown}>
          <Markdown text={event.message} onOpenFile={openFile} />
        </div>
      ) : (
        <p title={event.kind === "agent.files" ? (event.message ?? undefined) : undefined}>
          {fromUser ? (
            <>
              <strong>{messageSender(event)}: </strong>
              <ReferenceText text={event.message ?? event.kind} />
            </>
          ) : (
            (event.message ?? event.kind)
          )}
        </p>
      )}
      <CommentCards comments={eventComments(event)} />
      {children}
    </li>
  );
}

function eventStyle(kind: string): string | undefined {
  if (kind === "user.message" || kind === "user.answer") return styles.feedUser;
  if (
    kind === "agent.error" ||
    kind === "run.start_failed" ||
    kind === "workspace.merge_failed" ||
    kind === "workspace.save_failed"
  )
    return styles.feedError;
  if (kind === "agent.files") return styles.feedTool;
  if (isResponse(kind)) return styles.feedMessage;
  return styles.feedSystem;
}

// Agent responses are Markdown. Other entries stay plain so commands and errors aren't reformatted.
function isResponse(kind: string): boolean {
  return kind === "agent.message" || kind === "run.exited";
}
