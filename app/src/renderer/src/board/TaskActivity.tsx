import type { AttachmentArtifact, Event, Run } from "#schema";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { api } from "../api";
import styles from "../App.module.css";
import { taskActivityRows, messageSender } from "./activity-events";
import { AttachmentList, type ImagePreview } from "./Attachments";
import { commentCount, eventComments } from "./DiffComments";
import { openTaskFileLink, type TaskFilePreview } from "./links";
import { TaskActivityTimeline } from "./TaskActivityTimeline";
import { ReferenceText } from "./TaskReferences";
import { Modal } from "./Modal";
import { errorMessage } from "./task-display";

type Page = "latest" | "older" | "newer";
const pageSize = 100;
const historyThreshold = 120;

export function TaskActivity({
  taskId,
  onOpenFile,
  runs,
  prompt,
  promptCreatedAt,
  taskUpdatedAt,
  onOriginalImageCount,
  footer,
  active = true,
  compacting = false,
}: {
  taskId: string;
  onOpenFile: (preview: TaskFilePreview) => void;
  runs: readonly Run[] | undefined;
  prompt: string;
  promptCreatedAt: number;
  taskUpdatedAt: number;
  onOriginalImageCount: (count: number) => void;
  /** Live content after the history, such as a pending agent question. */
  footer?: ReactNode;
  active?: boolean;
  compacting?: boolean;
}) {
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState<Page | null>("latest");
  const [hasOlder, setHasOlder] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [error, setError] = useState<{ page: Page; message: string } | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const generation = useRef(0);
  const cursors = useRef<{ oldest?: string; newest?: string }>({});
  const fetching = useRef(false);
  const feed = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<{ height: number; top: number } | null>(null);
  const followOutput = useRef(true);
  const lastInput = useRef(-Infinity);
  const openFile = useCallback(
    (href: string) =>
      void openTaskFileLink(taskId, href)
        .then((preview) => {
          if (preview && feed.current?.getClientRects().length) onOpenFile(preview);
        })
        .catch(console.error),
    [taskId, onOpenFile],
  );
  // Pagination cursors always use the raw history, including hidden entries.
  const rows = taskActivityRows(events, runs);
  const newestFirst = [...events].reverse();
  const latestRun = runs?.at(-1);
  const context =
    latestRun?.provider === "codex"
      ? newestFirst.find(
          (event) =>
            event.runId === latestRun.id && event.kind === "run.usage" && "context" in event.data,
        )?.data["context"]
      : null;
  const sample = context && typeof context === "object" && !Array.isArray(context) ? context : null;
  const used = sample?.["used"];
  const limit = sample?.["limit"];
  const contextPercent =
    typeof used === "number" && typeof limit === "number" && limit > 0
      ? Math.round((used / limit) * 100)
      : null;
  const latestReply = newestFirst.find((event) => event.kind === "user.message");
  const latestPrompt = latestReply?.message ?? prompt;
  const latestComments = latestReply ? eventComments(latestReply).length : 0;
  const latestPromptDate = new Date(latestReply?.createdAt ?? promptCreatedAt);
  const latestPromptTime = latestPromptDate.toLocaleString([], {
    dateStyle: "medium",
    timeStyle: "short",
  });
  // The original prompt is task intent, not an event. Once a reply takes over the pinned
  // header, show the original at the start of the timeline when no older history remains.
  const showOriginalPrompt = latestReply !== undefined && !hasOlder;
  const [attachments, setAttachments] = useState<AttachmentArtifact[]>([]);
  // Task edits can add prompt images, and new replies can add their own images.
  const latestReplyId = latestReply?.id;
  useEffect(() => {
    let active = true;
    void api.call("attachments.list", { taskId }).then(
      (result) => {
        if (!active) return;
        setAttachments(result.attachments);
        onOriginalImageCount(result.attachments.filter((image) => image.eventId === null).length);
      },
      () => {}, // Images are supplementary; the timeline stays usable without them.
    );
    return () => {
      active = false;
    };
  }, [taskId, taskUpdatedAt, latestReplyId, onOriginalImageCount]);
  const imagesFor = (eventId: string | null) => (
    <AttachmentList
      attachments={attachments.filter((attachment) => attachment.eventId === eventId)}
      onPreview={setPreview}
    />
  );

  const load = useCallback(
    async (page: Page) => {
      if (fetching.current) return;
      const current = generation.current;
      fetching.current = true;
      setLoading(page);
      setError(null);
      try {
        let count: number;
        do {
          const beforeId = page === "older" ? cursors.current.oldest : undefined;
          const afterId = page === "newer" ? cursors.current.newest : undefined;
          const result = await api.call("events.list", {
            taskId,
            limit: pageSize,
            order: page === "newer" ? "asc" : "desc",
            ...(beforeId === undefined ? {} : { beforeId }),
            ...(afterId === undefined ? {} : { afterId }),
          });
          if (current !== generation.current) return;
          count = result.events.length;
          const batch = page === "newer" ? result.events : [...result.events].reverse();
          const oldest = batch[0]?.id;
          const newest = batch.at(-1)?.id;
          if (page === "latest" || page === "older") {
            setHasOlder(count === pageSize);
            if (oldest) cursors.current.oldest = oldest;
          } else if (!cursors.current.oldest && oldest) {
            cursors.current.oldest = oldest;
          }
          if (page !== "older" && newest) cursors.current.newest = newest;
          if (page === "older" && feed.current && !followOutput.current) {
            // Measure when the response arrives, so scrolling during the request is respected.
            prependAnchor.current = {
              height: feed.current.scrollHeight,
              top: feed.current.scrollTop,
            };
          }
          setEvents((previous) => {
            if (page === "latest") return batch;
            const ids = new Set(previous.map((event) => event.id));
            const additions = batch.filter((event) => !ids.has(event.id));
            return page === "older" ? [...additions, ...previous] : [...previous, ...additions];
          });
          // Catch up on a burst of new output without fetching any older history.
        } while (page === "newer" && count === pageSize);
      } catch (reason) {
        if (current === generation.current) setError({ page, message: errorMessage(reason) });
      } finally {
        if (current === generation.current) {
          setLoading(null);
          fetching.current = false;
        }
      }
    },
    [taskId],
  );

  useEffect(() => {
    generation.current++;
    cursors.current = {};
    fetching.current = false;
    prependAnchor.current = null;
    followOutput.current = true;
    setEvents([]);
    setHasOlder(false);
    void load("latest");
    return () => {
      generation.current++;
    };
  }, [load]);
  useEffect(() => {
    const onInput = () => {
      lastInput.current = performance.now();
    };
    document.addEventListener("input", onInput, true);
    return () => document.removeEventListener("input", onInput, true);
  }, []);
  useLayoutEffect(() => {
    const element = feed.current;
    if (!element) return;
    if (prependAnchor.current && !followOutput.current) {
      const { height, top } = prependAnchor.current;
      element.scrollTop = top + element.scrollHeight - height;
    }
    prependAnchor.current = null;
    const update = () => {
      if (followOutput.current) element.scrollTop = element.scrollHeight;
      setShowScrollToBottom(element.scrollHeight - element.scrollTop - element.clientHeight > 2);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [events, loading, error, compacting]);
  useEffect(() => {
    // Continue through pages of hidden tool results, or fill a viewport with little output.
    const element = feed.current;
    if (
      active &&
      element &&
      element.scrollTop < historyThreshold &&
      (!followOutput.current || element.scrollHeight <= element.clientHeight + 2) &&
      hasOlder &&
      !error &&
      !loading
    )
      void load("older");
  }, [active, load, events, hasOlder, error, loading]);
  useEffect(() => {
    if (!active || error) return;
    const poll = window.setInterval(() => void load("newer"), 1_000);
    return () => window.clearInterval(poll);
  }, [active, load, error]);
  useEffect(() => {
    // Replace the pending row with the confirmed event without waiting for the next poll.
    if (!compacting) void load("newer");
  }, [compacting, load]);

  const activityError = error && (
    <div className={styles.error} role="alert">
      <p>{error.message}</p>
      <button type="button" disabled={loading !== null} onClick={() => void load(error.page)}>
        Retry activity
      </button>
    </div>
  );
  return (
    <section className={styles.activity} aria-label="Task activity">
      <div
        className={styles.activityFeed}
        ref={feed}
        aria-busy={loading !== null}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (followOutput.current && performance.now() - lastInput.current < 100) {
            // Replacing text can briefly shrink the reply box, which moves the feed.
            element.scrollTop = element.scrollHeight;
            return;
          }
          const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
          followOutput.current = distance <= 2;
          setShowScrollToBottom(distance > 2);
          if (!followOutput.current && element.scrollTop < historyThreshold && hasOlder && !error)
            void load("older");
        }}
      >
        <div
          className={styles.pinnedPrompt}
          tabIndex={0}
          // The label replaces the content for assistive technology, so it carries the date too.
          aria-label={`Latest prompt, ${latestPromptTime}. Hover or focus to expand.`}
        >
          <div className={styles.pinnedLabel}>
            <span>Latest prompt</span>
            <time dateTime={latestPromptDate.toISOString()}>{latestPromptTime}</time>
            {contextPercent !== null && typeof used === "number" && typeof limit === "number" && (
              <span
                className={styles.contextUsage}
                title={`${used.toLocaleString()} / ${limit.toLocaleString()} tokens reported by Codex`}
              >
                {new Intl.NumberFormat("en", {
                  notation: "compact",
                  maximumSignificantDigits: 3,
                }).format(used)}{" "}
                context · {contextPercent}% used
              </span>
            )}
          </div>
          <div className={styles.feedUser}>
            <strong>{messageSender(latestReply)}:</strong>
            <p>
              <ReferenceText text={latestPrompt} />
            </p>
            {latestComments > 0 && (
              <span className={styles.help}>{commentCount(latestComments)}</span>
            )}
            {imagesFor(latestReply?.id ?? null)}
          </div>
        </div>
        {error?.page === "older" && activityError}
        {(rows.length > 0 || compacting) && (
          <TaskActivityTimeline
            rows={rows}
            originalPrompt={showOriginalPrompt ? prompt : null}
            imagesFor={imagesFor}
            openFile={openFile}
            compacting={compacting}
          />
        )}
        {footer}
        {!loading && !error && !footer && !compacting && rows.length === 0 && (
          <p className={styles.help}>No activity yet.</p>
        )}
        {loading === "latest" && (
          <p className={styles.help} role="status">
            Loading activity…
          </p>
        )}
        {error?.page !== "older" && activityError}
      </div>
      {showScrollToBottom && (
        <button
          type="button"
          className={styles.scrollToBottom}
          aria-label="Scroll to bottom of activity"
          title="Scroll to bottom of activity"
          onClick={() => {
            followOutput.current = true;
            if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
            setShowScrollToBottom(false);
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M12 4v16m-6-6 6 6 6-6"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      )}
      {preview && (
        <Modal
          title={preview.filename}
          busy={false}
          className={styles.attachmentPreviewDialog}
          onClose={() => {
            setPreview(null);
            window.requestAnimationFrame(() => preview.trigger.focus({ preventScroll: true }));
          }}
        >
          <img className={styles.attachmentPreviewImage} src={preview.src} alt={preview.filename} />
        </Modal>
      )}
    </section>
  );
}
