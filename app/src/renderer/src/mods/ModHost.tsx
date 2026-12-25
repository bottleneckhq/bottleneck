import type { TaskStatus } from "#schema";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { commentsRequestSchema } from "../../../contract/mod/comments";
import {
  modMessageSchema,
  openPaneRequestSchema,
  type ModPage,
  type ModTheme,
} from "../../../contract/mod/index";
import { editReplyComments, useReplyComments } from "../board/use-reply-draft";
import { modDocument } from "./document";
import styles from "./ModHost.module.css";

/** Move keyboard focus into a mod frame. The parent can do this; the sandboxed frame cannot steal it. */
export function focusFrame(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  // Pass focus through the shell so Chromium releases the previously focused frame.
  frame.parentElement?.focus({ preventScroll: true });
  frame.focus({ preventScroll: true });
  frame.contentWindow?.focus();
}

export function ModHost({
  page,
  sdk,
  active,
  embedded = false,
  paneId,
  theme,
  taskId,
  taskStatus,
  onOpenTask,
  paneData,
  onOpenPane,
  onSavePane,
  onFocus,
}: {
  page: ModPage;
  sdk: string;
  active: boolean;
  embedded?: boolean;
  /** The Workspace pane this mod is in. It never changes while the mod is mounted. */
  paneId?: string;
  theme: ModTheme;
  taskId?: string | undefined;
  taskStatus?: TaskStatus | undefined;
  onOpenTask: (id: string) => void;
  paneData?: string | undefined;
  onOpenPane?: (modId: string, data: string) => void;
  /** Saves JSON the mod sends for the pane. Left out when the shell keeps nothing for it. */
  onSavePane?: (data: string) => Promise<void>;
  /** Focus moved into the mod's frame. */
  onFocus?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const document = useMemo(() => modDocument(page), [page.css]);
  const content = useMemo(
    () => `${page.script}\n${page.css}\n${sdk}`,
    [page.script, page.css, sdk],
  );
  const comments = useReplyComments(page.manifest.comments && taskId, taskStatus);
  const current = {
    active,
    embedded,
    theme,
    taskId,
    comments,
    onOpenTask,
    paneData,
    onOpenPane,
    onSavePane,
    onFocus,
  };
  const latest = useRef(current);
  latest.current = current;
  const generation = useRef(0);
  const terminalFrame = useRef<string | null>(null);

  function context() {
    frame.current?.contentWindow?.postMessage(
      {
        type: "context",
        visible: latest.current.active,
        theme: latest.current.theme,
        embedded: latest.current.embedded,
        taskId: latest.current.taskId,
        paneData: latest.current.paneData,
      },
      "*",
    );
  }

  useLayoutEffect(() => {
    const current = ++generation.current;
    const owner = page.manifest.terminal ? window.crypto.randomUUID() : null;
    terminalFrame.current = owner;
    setError(null);
    setReady(false);
    const timer = setTimeout(() => setError("This mod did not finish loading."), 15_000);
    const receive = async (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const parsed = modMessageSchema.safeParse(event.data);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "error") {
        clearTimeout(timer);
        setError(message.message);
        return;
      }
      if (message.type === "ready") {
        clearTimeout(timer);
        setReady(true);
        // Focus before the mod sees that it is visible, so its own pane focus lands
        // in a frame that already accepts keys. A later effect must not steal it back.
        // In Workspace, only the pane that already has focus keeps it through loading.
        if (
          latest.current.active &&
          (!latest.current.embedded || window.document.activeElement === frame.current)
        )
          focusFrame(frame.current);
        context();
        return;
      }
      if (message.type === "focus") {
        // When focus moves between two frames, `activeElement` can keep naming the old one,
        // so trust the frame while any frame is active. The report can also arrive just
        // before the shell gives up focus, so look again shortly.
        const report = () => {
          const inFrame = window.document.activeElement?.tagName === "IFRAME";
          if (inFrame) latest.current.onFocus?.();
          return inFrame;
        };
        if (!report()) setTimeout(report, 100);
        return;
      }
      if (message.type === "shortcut") {
        if (latest.current.active) {
          const bracket = {
            "[": { code: "BracketLeft", shiftKey: true },
            "]": { code: "BracketRight", shiftKey: true },
            previousPane: { key: "[", code: "BracketLeft" },
            nextPane: { key: "]", code: "BracketRight" },
          }[message.key as string];
          const digit = /^[1-9]$/.test(message.key) ? `Digit${message.key}` : undefined;
          window.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: message.key,
              ctrlKey: message.command,
              ...bracket,
              ...(digit && { code: digit }),
              ...(/^[A-Z]$/.test(message.key) && { shiftKey: true }),
            }),
          );
        }
        return;
      }
      const source = event.source as Window;
      try {
        let result;
        if (message.type === "openTask") {
          if (!latest.current.active) throw new Error("Open this mod before navigating to a task.");
          latest.current.onOpenTask(message.taskId);
          result = { ok: true, data: null };
        } else if (message.type === "openPane") {
          const { active, onOpenPane } = latest.current;
          if (!active || !onOpenPane)
            throw new Error("Open this mod in an active Workspace pane first.");
          const request = openPaneRequestSchema.safeParse(message.request);
          if (!request.success)
            throw new Error(request.error.issues[0]?.message ?? "Invalid pane request.");
          const { modId, data } = request.data;
          JSON.parse(data);
          onOpenPane(modId, data);
          result = { ok: true, data: null };
        } else if (message.type === "savePane") {
          const { onSavePane } = latest.current;
          if (!onSavePane) throw new Error("This pane has no data that can be saved.");
          await onSavePane(message.data);
          result = { ok: true, data: null };
        } else if (message.type === "comments") {
          const { taskId, comments } = latest.current;
          if (!page.manifest.comments) throw new Error("This mod does not declare comments.");
          if (!taskId || !comments) throw new Error("Start this task before commenting on it.");
          const request = commentsRequestSchema.safeParse(message.request);
          if (!request.success)
            throw new Error(request.error.issues[0]?.message ?? "Invalid comment");
          await editReplyComments(taskId, request.data);
          result = { ok: true, data: null };
        } else if (message.type === "terminal") {
          if (!owner) throw new Error("This mod does not declare terminal access.");
          result = await window.bottleneck.modTerminal(
            page.manifest.id,
            owner,
            message.request,
            paneId,
          );
        } else {
          result = await window.bottleneck.invokeMod(page.manifest.id, message.request);
        }
        if (current === generation.current)
          source.postMessage({ type: "result", id: message.id, result }, "*");
      } catch (reason) {
        if (current === generation.current)
          source.postMessage(
            {
              type: "result",
              id: message.id,
              result: {
                ok: false,
                error: {
                  code: "internal",
                  message: reason instanceof Error ? reason.message : "The mod request failed",
                },
              },
            },
            "*",
          );
      }
    };
    window.addEventListener("message", receive);
    return () => {
      generation.current++;
      if (owner && terminalFrame.current === owner) {
        terminalFrame.current = null;
        void window.bottleneck.releaseModTerminalFrame(owner).catch(console.error);
      }
      clearTimeout(timer);
      window.removeEventListener("message", receive);
    };
  }, [page.manifest.id, page.manifest.terminal, page.manifest.comments, content, attempt]);

  useEffect(() => {
    if (error && terminalFrame.current) {
      const owner = terminalFrame.current;
      terminalFrame.current = null;
      void window.bottleneck.releaseModTerminalFrame(owner).catch(console.error);
    }
  }, [error]);

  useEffect(context, [active, theme, ready, taskId, paneData]);
  useEffect(() => {
    if (ready) frame.current?.contentWindow?.postMessage({ type: "comments", comments }, "*");
  }, [ready, comments]);

  // A hidden frame keeps focus, so its keys would never reach the shell's shortcuts.
  // Focusing the frame when its page is shown lets the mod handle keys immediately.
  // The mod may then focus one of its controls. Only `active` is a dependency: focusing
  // again once the mod is ready would replace that control.
  useLayoutEffect(() => {
    const frameElement = frame.current;
    if (!frameElement) return;
    if (!active) {
      if (window.document.activeElement !== frameElement) return;
      frameElement.blur();
      window.focus();
      return;
    }
    if (embedded) return;
    // The page was display:none until this commit. Measure so focus sees it shown.
    frameElement.getBoundingClientRect();
    focusFrame(frameElement);
  }, [active, embedded]);

  return (
    <section
      className={styles.page}
      hidden={!active}
      aria-label={`${page.manifest.name} mod`}
      tabIndex={-1}
    >
      {error ? (
        <div className={styles.error} role="alert">
          <p>
            {page.manifest.name}: {error}
          </p>
          <button onClick={() => setAttempt((value) => value + 1)}>Reload mod</button>
        </div>
      ) : (
        <>
          {!ready && (
            <p className={styles.loading} role="status">
              Opening {page.manifest.name}…
            </p>
          )}
          <iframe
            key={`${content}-${Boolean(page.manifest.terminal)}-${attempt}`}
            ref={frame}
            title={`${page.manifest.name} mod`}
            className={styles.frame}
            sandbox="allow-scripts"
            srcDoc={document}
            onLoad={() =>
              frame.current?.contentWindow?.postMessage(
                { type: "bootstrap", sdk, script: page.script },
                "*",
              )
            }
          />
        </>
      )}
    </section>
  );
}
