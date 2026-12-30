import type { Event, Run } from "#schema";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { maxSideQuote } from "../../../shared/side-chats";
import styles from "../App.module.css";
import {
  formatDuration,
  fullTime,
  messageSender,
  shortTime,
  taskActivityRows,
  workLabel,
  type ActivityStep,
  type ActivityTurn,
  type TaskActivityRow,
} from "./activity-events";
import { CitationCards, citationCount, eventCitations } from "./Citations";
import { CommentCards, commentCount, eventComments } from "./DiffComments";
import { CopyResponseButton } from "./CopyResponseButton";
import { ForkIcon, SideQuestionIcon } from "./icons";
import type { OpenFileLink } from "./links";
import { Markdown } from "./Markdown";
import detail from "./TaskDetail.module.css";
import { ReferenceText } from "./TaskReferences";

type RunTiming = Pick<Run, "id" | "timing">;

interface TimelineContext {
  imagesFor: (eventId: string | null) => ReactNode;
  openFile: OpenFileLink;
  /** Forks from a response to a message. Returns nothing for one that can't be forked. */
  forkFrom?: ((response: Event, prompt: string) => (() => void) | undefined) | undefined;
  /** Whether text selected in a response can be cited in a reply. */
  citable?: ((response: Event) => boolean) | undefined;
  sideChats?: TimelineSideChats | undefined;
}

/** Side questions asked beside this conversation, which only the timeline links to. */
export interface TimelineSideChats {
  /** Starts one about a response. Returns nothing for a response that can't have one. */
  askAbout: (response: Event) => ((quote: string | null) => void) | undefined;
  open: (chatId: string) => void;
  /** What to show beside a question that has no answer. */
  status: (chatId: string) => string | null;
}

/** A message that starts a turn: the task's original prompt, which has no event, or a reply. */
interface Message {
  event: Event | null;
  text: string;
  createdAt: number;
}

const byYou = "You";

/**
 * The task's history as a ledger, with times in a gutter. Earlier turns can fold to one line, and
 * the message that started a turn stays in view while the turn is read.
 */
export function TaskActivityTimeline({
  turns,
  waiting = [],
  runs,
  prompt,
  promptCreatedAt,
  fold = false,
  compacting = false,
  ...context
}: TimelineContext & {
  turns: readonly ActivityTurn[];
  /** Messages for the next turn, sent while this one runs. */
  waiting?: readonly Event[];
  runs?: readonly RunTiming[] | undefined;
  /** The original prompt, or null when it is shown elsewhere. */
  prompt: string | null;
  promptCreatedAt: number;
  /** Folds every turn but the latest. */
  fold?: boolean;
  /** Shows a live row until the provider confirms compaction. */
  compacting?: boolean;
}) {
  return (
    <>
      {turns.map((turn, index) => {
        const latest = index === turns.length - 1;
        const messages = turn.prompts.map(eventMessage);
        if (turn.original && prompt?.trim())
          messages.unshift({ event: null, text: prompt, createdAt: promptCreatedAt });
        const rows = taskActivityRows(turn.events, runs);
        const body = () => (
          <>
            {turn.original && <Extras event={null} {...context} />}
            {turn.prompts.map((event) => (
              <Extras key={event.id} event={event} {...context} />
            ))}
            {rows.map((row) => (
              <Row
                key={rowKey(row)}
                row={row}
                openFile={context.openFile}
                citable={row.type === "event" && Boolean(context.citable?.(row.event))}
                sideChats={context.sideChats}
                onFork={
                  row.type === "event"
                    ? context.forkFrom?.(row.event, messages.at(-1)?.text ?? "")
                    : undefined
                }
              />
            ))}
          </>
        );
        if (fold && !latest)
          return <PastTurn key={turn.id} messages={messages} rows={rows} body={body} />;
        return (
          <section key={turn.id} className={detail.turn}>
            {messages.length > 0 && <Prompts messages={messages} latest={latest} />}
            {body()}
          </section>
        );
      })}
      {compacting && (
        <Entry>
          <p role="status" className={detail.system}>
            Context compacting…
          </p>
        </Entry>
      )}
      {waiting.length > 0 && (
        <section className={detail.waiting} aria-label="Waiting for the next turn">
          {waiting.map((event) => (
            <div key={event.id}>
              <MessageRow message={eventMessage(event)} waiting />
              <Extras event={event} {...context} />
            </div>
          ))}
        </section>
      )}
    </>
  );
}

/** One line of the ledger: a time or duration, then what happened. */
function Entry({
  when,
  title,
  children,
}: {
  when?: ReactNode;
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className={detail.entry}>
      <span className={detail.when} title={title}>
        {when}
      </span>
      <div className={detail.what}>{children}</div>
    </div>
  );
}

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{shortTime(at)}</time>;
}

function MessageText({ message: { event, text } }: { message: Message }) {
  const sender = messageSender(event ?? undefined);
  return (
    <p>
      {sender !== byYou && <strong>{sender}: </strong>}
      <ReferenceText text={text} />
    </p>
  );
}

function eventMessage(event: Event): Message {
  return { event, text: event.message ?? "", createdAt: event.createdAt };
}

function MessageRow({ message, waiting = false }: { message: Message; waiting?: boolean }) {
  const sender = messageSender(message.event ?? undefined);
  const time = <Time at={message.createdAt} />;
  const title = fullTime(message.createdAt);
  const when = waiting ? "Next turn" : time;
  if (sender !== byYou)
    return (
      <Entry when={when} title={title}>
        <MessageText message={message} />
      </Entry>
    );
  return (
    <div className={detail.messageRow}>
      <div className={detail.messageBubble}>
        <div className={detail.messageMeta}>
          <strong>{sender}</strong>
          <span className={detail.when} title={title}>
            {when}
          </span>
        </div>
        <MessageText message={message} />
      </div>
    </div>
  );
}

/**
 * Stays at the top while its turn is read. Long prompts show in full where they were sent, are
 * trimmed once they stick over the turn, and then expand on hover or focus.
 */
function Prompts({ messages, latest }: { messages: Message[]; latest: boolean }) {
  const comments = messages.reduce(
    (total, { event }) => total + (event ? eventComments(event).length : 0),
    0,
  );
  const citations = messages.reduce(
    (total, { event }) => total + (event ? eventCitations(event).length : 0),
    0,
  );
  const slot = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const text = messages.map((message) => message.text).join("\n");
  useLayoutEffect(() => {
    const slotElement = slot.current;
    const boxElement = box.current;
    if (!slotElement || !boxElement) return;
    const measure = () => {
      if (boxElement.getClientRects().length === 0) return; // Hidden, so it has no size yet.
      const heightWhen = (state: "full" | "trimmed") => {
        slotElement.dataset["measure"] = state;
        return boxElement.getBoundingClientRect().height;
      };
      const full = heightWhen("full");
      // Set before trimming, so the feed never gets shorter and loses its scroll position.
      slotElement.style.setProperty("--prompt-height", `${full}px`);
      slotElement.style.setProperty("--prompt-hidden", `${full - heightWhen("trimmed")}px`);
      delete slotElement.dataset["measure"];
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(boxElement);
    return () => observer.disconnect();
  }, [text, comments, citations]);
  return (
    <div ref={slot} className={detail.promptSlot}>
      <div
        ref={box}
        className={detail.prompts}
        data-several={messages.length > 1 ? "" : undefined}
        tabIndex={0}
        role="group"
        aria-label={`${latest ? "Latest prompt" : "Prompt"}, ${fullTime(messages.at(-1)!.createdAt)}`}
      >
        {messages.map((message) => (
          <MessageRow key={message.event?.id ?? "original"} message={message} />
        ))}
        {comments > 0 && (
          <Entry>
            <span className={styles.help}>{commentCount(comments)}</span>
          </Entry>
        )}
        {citations > 0 && (
          <Entry>
            <span className={styles.help}>{citationCount(citations)}</span>
          </Entry>
        )}
      </div>
    </div>
  );
}

/** What came with a message: images, citations, and comments on the diff. */
function Extras({ event, imagesFor }: TimelineContext & { event: Event | null }) {
  const comments = event ? eventComments(event) : [];
  return (
    <div className={detail.extras}>
      {imagesFor(event?.id ?? null)}
      <CitationCards citations={event ? eventCitations(event) : []} />
      <CommentCards comments={comments} />
    </div>
  );
}

function PastTurn({
  messages,
  rows,
  body,
}: {
  messages: Message[];
  rows: readonly TaskActivityRow[];
  /** Built only while open, so long histories stay cheap. */
  body: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const first = messages[0];
  const worked = rows.reduce((total, row) => total + (row.type === "work" ? row.durationMs : 0), 0);
  return (
    <details
      className={detail.past}
      open={open}
      onToggle={(event) => {
        // A disclosure inside this turn reports here too.
        if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
      }}
    >
      <summary>
        <span className={detail.when} title={first && fullTime(first.createdAt)}>
          {first && <Time at={first.createdAt} />}
        </span>
        <div className={detail.pastPrompt}>
          {open && first ? (
            <p>Earlier turn</p>
          ) : first ? (
            <MessageText message={first} />
          ) : (
            <p>Earlier activity</p>
          )}
        </div>
        <span className={detail.when} title={worked > 0 ? "Time worked" : undefined}>
          {worked > 0 && formatDuration(worked)}
        </span>
      </summary>
      {open && (
        <>
          {messages.map((message) => (
            <MessageRow key={message.event?.id ?? "original"} message={message} />
          ))}
          {body()}
        </>
      )}
    </details>
  );
}

function rowKey(row: TaskActivityRow): string {
  if (row.type === "work") return `work-${row.exit.id}`;
  return row.type === "event" ? row.event.id : row.events[0].id;
}

function Row({
  row,
  openFile,
  citable,
  sideChats,
  onFork,
}: {
  row: TaskActivityRow;
  openFile: OpenFileLink;
  citable: boolean;
  sideChats?: TimelineSideChats | undefined;
  onFork?: (() => void) | undefined;
}) {
  if (
    row.type === "event" &&
    (row.event.kind === "user.message" || row.event.kind === "user.answer")
  )
    return <MessageRow message={eventMessage(row.event)} />;
  if (row.type !== "work") {
    const ended = row.type === "event" && row.event.kind === "run.exited";
    if (ended && !row.event.message) return null;
    if (row.type === "event" && row.event.kind === "side.question")
      return <SideQuestionRow event={row.event} sideChats={sideChats} />;
    const onAsk = row.type === "event" ? sideChats?.askAbout(row.event) : undefined;
    const response = row.type === "event" && isResponse(row.event.kind) ? row.event.message : null;
    return (
      <Entry
        {...(ended && {
          when: <Time at={row.event.createdAt} />,
          title: `Finished ${fullTime(row.event.createdAt)}`,
        })}
      >
        <Step step={row} openFile={openFile} citable={citable} />
        {response && (
          <div className={detail.responseActions}>
            <CopyResponseButton text={response} />
            {onAsk && (
              <button
                type="button"
                className={`${styles.iconButton} ${detail.responseAction}`}
                aria-label="Ask a side question"
                title="Ask a side question about this response, or the part you selected"
                // Pressing the button must not clear the selection it asks about.
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) =>
                  onAsk(selectedText(event.currentTarget.closest(`.${detail.what}`)))
                }
              >
                <SideQuestionIcon />
              </button>
            )}
            {onFork && (
              <button
                type="button"
                className={`${styles.iconButton} ${detail.responseAction}`}
                aria-label="Fork as a new task"
                title="Fork as a new task"
                onClick={onFork}
              >
                <ForkIcon />
              </button>
            )}
          </div>
        )}
      </Entry>
    );
  }
  const duration = formatDuration(row.durationMs);
  return (
    <Entry when={duration} title={`Worked for ${duration}`}>
      {row.steps.length === 0 ? (
        <p className={detail.system}>Worked</p>
      ) : (
        <details className={detail.steps}>
          <summary>{workLabel(row.steps)}</summary>
          <ol>
            {row.steps.map((step) => (
              <li key={rowKey(step)}>
                <Step step={step} openFile={openFile} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </Entry>
  );
}

/** The text selected within an element, or null when the selection is empty or goes outside it. */
function selectedText(element: Element | null): string | null {
  const selection = window.getSelection();
  if (!element || !selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!element.contains(range.commonAncestorContainer)) return null;
  return selection.toString().trim().slice(0, maxSideQuote) || null;
}

/** Where a side question was asked. Its answer is only in the side panel. */
function SideQuestionRow({
  event,
  sideChats,
}: {
  event: Event;
  sideChats: TimelineSideChats | undefined;
}) {
  const status = sideChats?.status(event.id);
  return (
    <Entry when={<Time at={event.createdAt} />} title={fullTime(event.createdAt)}>
      <button
        type="button"
        className={detail.sideQuestion}
        title="Open this side question"
        disabled={!sideChats}
        onClick={() => sideChats?.open(event.id)}
      >
        <SideQuestionIcon />
        <span>{event.message}</span>
        {status && <em>{status}</em>}
      </button>
    </Entry>
  );
}

function Step({
  step,
  openFile,
  citable = false,
}: {
  step: ActivityStep;
  openFile: OpenFileLink;
  citable?: boolean;
}) {
  if (step.type === "event")
    return <ActivityEvent event={step.event} openFile={openFile} citable={citable} />;
  const count = step.events.length;
  if (step.type === "worktrees")
    return (
      <details className={detail.steps}>
        <summary>
          {step.events[0].kind === "workspace.restored" ? "Restored" : "Created"} {count} worktrees
        </summary>
        <ol>
          {step.events.map((event) => (
            <li key={event.id}>
              <ActivityEvent event={event} openFile={openFile} citable={false} />
            </li>
          ))}
        </ol>
      </details>
    );
  return (
    <details className={detail.steps}>
      <summary>
        Ran {count} {count === 1 ? "command" : "commands"}
      </summary>
      <ol>
        {step.events.map((event) => {
          const command = event.message?.replace(/^Running: /, "") || "Command";
          return (
            <li key={event.id} className={detail.tool}>
              <p title={command}>{command}</p>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

function ActivityEvent({
  event,
  openFile,
  citable,
}: {
  event: Event;
  openFile: OpenFileLink;
  citable: boolean;
}) {
  if (isResponse(event.kind) && event.message)
    return (
      <div
        className={`${styles.markdown} ${detail.response}`}
        data-citable={citable ? "" : undefined}
      >
        <Markdown text={event.message} onOpenFile={openFile} />
      </div>
    );
  const text = event.message ?? event.kind;
  if (event.kind === "agent.handoff_summary")
    return (
      <details className={detail.steps}>
        <summary>Summary for the next session</summary>
        <div className={`${styles.markdown} ${detail.response}`}>
          <Markdown text={text} onOpenFile={openFile} />
        </div>
      </details>
    );
  if (
    event.kind === "agent.context_fresh" ||
    event.kind === "agent.switched" ||
    event.kind === "agent.forked"
  )
    return (
      <p className={detail.divider}>
        <span>
          <ReferenceText text={text} />
        </span>
      </p>
    );
  return (
    <p className={eventStyle(event.kind)} title={event.kind === "agent.files" ? text : undefined}>
      {text}
    </p>
  );
}

function eventStyle(kind: string): string | undefined {
  if (
    kind === "agent.error" ||
    kind === "run.start_failed" ||
    kind === "workspace.merge_failed" ||
    kind === "workspace.target_kept" ||
    kind === "workspace.save_failed"
  )
    return detail.failure;
  return kind === "agent.files" ? detail.tool : detail.system;
}

// Agent responses and lists of created tasks are Markdown. Other entries stay plain so commands and errors aren't reformatted.
function isResponse(kind: string): boolean {
  return kind === "agent.message" || kind === "run.exited" || kind === "task.delegated";
}
