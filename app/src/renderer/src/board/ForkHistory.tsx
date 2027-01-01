import type { Task } from "#schema";
import { useEffect, useState } from "react";

import styles from "../App.module.css";
import { readForkHistory } from "./fork-history";
import type { OpenFileLink } from "./links";
import detail from "./TaskDetail.module.css";
import { TaskActivityTimeline } from "./TaskActivityTimeline";

const noImages = () => null;

export function ForkHistory({
  fork: { taskId, eventId },
  openFile,
  fold,
}: {
  fork: NonNullable<Task["forkedFrom"]>;
  openFile: OpenFileLink;
  fold: boolean;
}) {
  const [history, setHistory] = useState<Awaited<ReturnType<typeof readForkHistory>> | null>(null);
  useEffect(() => {
    const request = new AbortController();
    void readForkHistory({ taskId, eventId }, request.signal).then((result) => {
      if (!request.signal.aborted) setHistory(result);
    });
    return () => request.abort();
  }, [taskId, eventId]);

  return (
    <>
      <p className={detail.historyDivider}>Previous conversation</p>
      {!history && (
        <p role="status" className={`${styles.help} ${detail.notice}`}>
          Loading previous messages…
        </p>
      )}
      {history?.incomplete && (
        <p role="status" className={`${styles.help} ${detail.notice}`}>
          {history.segments.length
            ? "Some previous messages are unavailable."
            : "Previous messages are unavailable."}
        </p>
      )}
      {history?.segments.map(({ task, turns }) => (
        <TaskActivityTimeline
          key={task.id}
          turns={turns}
          prompt={task.body.trim() ? task.body : task.forkedFrom ? null : task.title}
          promptCreatedAt={task.createdAt}
          fold={fold}
          imagesFor={noImages}
          openFile={openFile}
        />
      ))}
      <p className={detail.historyDivider}>Fork starts here</p>
    </>
  );
}
