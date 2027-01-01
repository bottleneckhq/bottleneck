import type { AttachmentArtifact, Event, Run, Task } from "#schema";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { api } from "../api";
import styles from "../App.module.css";
import { activityTurns } from "./activity-events";
import { AttachmentList, type ImagePreview } from "./Attachments";
import { CiteButton } from "./CiteButton";
import { ForkHistory } from "./ForkHistory";
import { forkableRun, ForkNavigation, latestForkPoint, type ForkPoint } from "./fork-task";
import { openTaskFileLink, type OpenFileLink, type TaskFilePreview } from "./links";
import { TaskActivityTimeline } from "./TaskActivityTimeline";
import { SideChatPanel } from "./SideChatPanel";
import type { SideChatsState } from "./use-side-chats";
import detail from "./TaskDetail.module.css";
import { Modal } from "./Modal";
import { errorMessage } from "./task-display";

type Page = "latest" | "older" | "newer";
const pageSize = 100;
const historyThreshold = 120;

/** How much of the model's window the conversation fills, as Codex last reported it. */
export interface ContextUsage {
  used: number;
  limit: number;
}

export function TaskActivity({
  taskId,
  forkedFrom,
  onOpenFile,
  runs,
  prompt,
  promptCreatedAt,
  taskUpdatedAt,
  onOriginalImageCount,
  onContextUsage,
  onForkPoint,
  fold = false,
  active = true,
  compacting = false,
  onCite,
  sideChats,
  onAddToReply,
}: {
  taskId: string;
  forkedFrom?: Task["forkedFrom"];
  onOpenFile: (preview: TaskFilePreview) => void;
  runs: readonly Run[] | undefined;
  /** Null while the prompt is edited above the activity. */
  prompt: string | null;
  promptCreatedAt: number;
  taskUpdatedAt: number;
  onOriginalImageCount: (count: number) => void;
  onForkPoint?: (point: ForkPoint | null) => void;
  onContextUsage?: (usage: ContextUsage | null) => void;
  /** Folds every turn but the latest to one line. */
  fold?: boolean;
  active?: boolean;
  compacting?: boolean;
  /** Adds a selected passage to the reply. Without it, responses can't be cited. */
  onCite?: ((excerpt: string) => void) | undefined;
  /** Side questions, shown in a panel beside the activity. */
  sideChats?: SideChatsState;
  onAddToReply?: (text: string) => void;
}) {
  const fork = useContext(ForkNavigation);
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
  const openFile = useCallback<OpenFileLink>(
    (href, where) => {
      if (where === "source") {
        onOpenFile({ kind: "files", selection: { kind: "link", href } });
        return;
      }
      if (where) {
        void window.bottleneck.openFile(taskId, href, where).catch(console.error);
        return;
      }
      void openTaskFileLink(taskId, href)
        .then((preview) => {
          if (preview && feed.current?.getClientRects().length) onOpenFile(preview);
        })
        .catch(console.error);
    },
    [taskId, onOpenFile],
  );
  // Pagination cursors always use the raw history, including hidden entries.
  const { turns, waiting } = useMemo(
    () => activityTurns(events, hasOlder, runs),
    [events, hasOlder, runs],
  );
  useEffect(() => {
    onForkPoint?.(latestForkPoint(taskId, turns, runs, prompt));
  }, [onForkPoint, taskId, turns, runs, prompt]);
  // A long turn can start on an older page. Its prompt is needed to show what it is about.
  const missingPrompt = hasOlder && turns.at(-1)?.prompts.length === 0;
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
  const usedTokens = typeof used === "number" ? used : null;
  const tokenLimit = typeof limit === "number" && limit > 0 ? limit : null;
  useEffect(() => {
    onContextUsage?.(
      usedTokens !== null && tokenLimit !== null ? { used: usedTokens, limit: tokenLimit } : null,
    );
  }, [onContextUsage, usedTokens, tokenLimit]);
  const latestReplyId = newestFirst.find((event) => event.kind === "user.message")?.id;
  const [attachments, setAttachments] = useState<AttachmentArtifact[]>([]);
  // Task edits can add prompt images, and new replies can add their own images.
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
            if (additions.length === 0) return previous;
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
  }, [events, loading, error, compacting, fold]);
  useEffect(() => {
    // Continue through pages of hidden tool results, or fill a viewport with little output.
    const element = feed.current;
    if (
      active &&
      element &&
      (missingPrompt ||
        (element.scrollTop < historyThreshold &&
          (!followOutput.current || element.scrollHeight <= element.clientHeight + 2))) &&
      hasOlder &&
      !error &&
      !loading
    )
      void load("older");
  }, [active, load, events, hasOlder, missingPrompt, error, loading]);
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
    <div className={`${styles.error} ${detail.notice}`} role="alert">
      <p>{error.message}</p>
      <button type="button" disabled={loading !== null} onClick={() => void load(error.page)}>
        Retry activity
      </button>
    </div>
  );
  return (
    <div className={detail.split} data-draft={prompt === null && !forkedFrom ? "" : undefined}>
      <section className={detail.activity} aria-label="Task activity">
        <div
          className={detail.feed}
          ref={feed}
          aria-busy={loading !== null}
          onClickCapture={(event) => {
            if (!(event.target instanceof Element && event.target.closest("summary"))) return;
            // Opening a turn or its steps must not scroll past what was opened.
            const element = event.currentTarget;
            followOutput.current = false;
            // Once it has opened or folded, the end may still be in view without a scroll.
            window.setTimeout(() => {
              if (element.scrollHeight - element.scrollTop - element.clientHeight <= 2)
                followOutput.current = true;
            }, 300);
          }}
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
          {error?.page === "older" && activityError}
          {forkedFrom && !hasOlder && loading !== "latest" && (
            <ForkHistory
              key={forkedFrom.eventId}
              fork={forkedFrom}
              openFile={openFile}
              fold={fold}
            />
          )}
          <TaskActivityTimeline
            turns={turns}
            waiting={waiting}
            runs={runs}
            prompt={prompt}
            promptCreatedAt={promptCreatedAt}
            fold={fold}
            imagesFor={imagesFor}
            openFile={openFile}
            citable={
              onCite &&
              // Google objects to sending Antigravity's replies to other sessions.
              ((response) =>
                runs?.some(
                  ({ id, provider }) => id === response.runId && provider !== "antigravity",
                ) ?? false)
            }
            forkFrom={
              fork &&
              ((response, prompt) => {
                const run = forkableRun(response, runs);
                return run && (() => fork({ taskId, response, run, prompt }));
              })
            }
            sideChats={
              sideChats && {
                askAbout: (response) =>
                  forkableRun(response, runs) &&
                  ((quote) => sideChats.show({ chatId: null, responseId: response.id, quote })),
                open: (chatId) => sideChats.show({ chatId, responseId: null, quote: null }),
                status: sideChats.status,
              }
            }
            compacting={compacting}
          />
          {loading === "latest" && (
            <p className={`${styles.help} ${detail.notice}`} role="status">
              Loading activity…
            </p>
          )}
          {error?.page !== "older" && activityError}
        </div>
        {onCite && <CiteButton feed={feed} onCite={onCite} />}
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
            <img
              className={styles.attachmentPreviewImage}
              src={preview.src}
              alt={preview.filename}
            />
          </Modal>
        )}
      </section>
      {sideChats?.view && (
        <SideChatPanel sideChats={sideChats} openFile={openFile} onAddToReply={onAddToReply} />
      )}
    </div>
  );
}
