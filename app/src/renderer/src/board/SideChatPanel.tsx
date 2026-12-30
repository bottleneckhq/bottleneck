import { useEffect, useRef, useState } from "react";

import type { SideExchange } from "../../../shared/side-chats";
import styles from "../App.module.css";
import { CopyResponseButton } from "./CopyResponseButton";
import { CloseIcon } from "./icons";
import type { OpenFileLink } from "./links";
import { Markdown } from "./Markdown";
import { hasCommand } from "./shortcuts";
import { errorMessage, providerLabels } from "./task-display";
import detail from "./TaskDetail.module.css";
import { ReferenceText } from "./TaskReferences";
import type { SideChatsState } from "./use-side-chats";

/** What "Add to reply" writes, so the task's agent knows where it came from. */
const replyText = ({ question, message }: SideExchange) =>
  `From a side question you haven't seen:\n\nQuestion: ${question}\n\nAnswer: ${message ?? ""}`;

/** Questions about the conversation, beside it. The task's agent never sees them. */
export function SideChatPanel({
  sideChats,
  openFile,
  onAddToReply,
}: {
  sideChats: SideChatsState;
  openFile: OpenFileLink;
  onAddToReply?: ((text: string) => void) | undefined;
}) {
  const { chats, view, draft, setDraft } = sideChats;
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const chatId = view?.chatId ?? null;
  const chat = chats.find(({ id }) => id === chatId);
  const last = chat?.exchanges.at(-1);
  const answering = last?.state === "answering";
  const sendable = Boolean(draft.trim()) && !answering && !asking;

  useEffect(() => {
    input.current?.focus();
    setError(null);
  }, [chatId, view?.responseId]);
  useEffect(() => {
    // Long answers are read from the question down.
    const newest = feed.current?.lastElementChild;
    if (feed.current && newest instanceof HTMLElement)
      feed.current.scrollTop = newest.offsetTop - feed.current.offsetTop;
  }, [last?.id, last?.state]);
  if (!view) return null;

  async function ask() {
    if (!view || !sendable) return;
    setAsking(true);
    setError(null);
    try {
      await sideChats.ask(draft.trim(), view);
      setDraft("");
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setAsking(false);
    }
  }

  return (
    <aside
      className={detail.side}
      aria-label="Side question"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        // Escape would otherwise also close the task.
        event.preventDefault();
        event.stopPropagation();
        sideChats.close();
      }}
    >
      <header className={detail.sideHead}>
        {chats.length > 1 || (chats.length === 1 && !chat) ? (
          <select
            aria-label="Side question"
            value={chatId ?? ""}
            onChange={(event) =>
              event.target.value
                ? sideChats.show({ chatId: event.target.value, responseId: null, quote: null })
                : sideChats.startNew()
            }
          >
            {!chat && <option value="">New side question</option>}
            {[...chats].reverse().map(({ id, exchanges }) => (
              <option key={id} value={id}>
                {exchanges[0]!.question.slice(0, 80)}
              </option>
            ))}
          </select>
        ) : (
          <h2>Side question</h2>
        )}
        {chat && (
          <button type="button" className={styles.textButton} onClick={sideChats.startNew}>
            New
          </button>
        )}
        <button
          type="button"
          className={styles.iconButton}
          aria-label="Close side question"
          title="Close (Esc)"
          onClick={sideChats.close}
        >
          <CloseIcon />
        </button>
      </header>
      <div className={detail.sideFeed} ref={feed}>
        {!chat && (
          <>
            {view.quote && <blockquote className={detail.sideQuote}>{view.quote}</blockquote>}
            <p className={styles.help}>
              {view.responseId
                ? "The agent answers with the conversation up to this response."
                : "The agent answers with the conversation so far."}{" "}
              It can read files but not change them. The task keeps going and won’t see this.
            </p>
          </>
        )}
        {chat?.recentOnly && (
          <p className={styles.help}>
            {providerLabels[chat.provider]} had only the recent messages, without tool output.
          </p>
        )}
        {chat?.exchanges.map((exchange) => (
          <article key={exchange.id}>
            {exchange.quote && (
              <blockquote className={detail.sideQuote}>{exchange.quote}</blockquote>
            )}
            <p className={detail.sideAsked}>
              <ReferenceText text={exchange.question} />
            </p>
            {exchange.state === "answered" ? (
              <>
                <div className={`${styles.markdown} ${detail.response}`}>
                  <Markdown text={exchange.message ?? ""} onOpenFile={openFile} />
                </div>
                <div className={detail.responseActions}>
                  <CopyResponseButton text={exchange.message ?? ""} />
                  {onAddToReply && (
                    <button
                      type="button"
                      className={styles.textButton}
                      title="Add this question and answer to your reply to the task"
                      onClick={() => onAddToReply(replyText(exchange))}
                    >
                      Add to reply
                    </button>
                  )}
                </div>
              </>
            ) : exchange.state === "answering" ? (
              <p className={detail.sideProgress} role="status">
                {exchange.message ?? "Answering…"}
              </p>
            ) : (
              <p className={exchange.state === "failed" ? styles.error : styles.help}>
                {exchange.message}
              </p>
            )}
          </article>
        ))}
      </div>
      <form
        className={detail.sideForm}
        onSubmit={(event) => {
          event.preventDefault();
          void ask();
        }}
      >
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
        <textarea
          ref={input}
          rows={2}
          aria-label={chat ? "Follow-up side question" : "Side question"}
          placeholder={chat ? "Ask a follow-up…" : "Ask a side question…"}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              event.key !== "Enter" ||
              !hasCommand(event.nativeEvent)
            )
              return;
            event.preventDefault();
            event.stopPropagation();
            void ask();
          }}
        />
        <footer>
          {answering && chatId && (
            <button
              type="button"
              onClick={() =>
                void sideChats
                  .stop(chatId)
                  .catch((reason: unknown) => setError(errorMessage(reason)))
              }
            >
              Stop
            </button>
          )}
          <button className={sendable ? styles.primary : undefined} disabled={!sendable}>
            Ask <kbd>⌘↵</kbd>
          </button>
        </footer>
      </form>
    </aside>
  );
}
