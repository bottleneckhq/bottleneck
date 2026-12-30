import { citationSchema, type Citation } from "#api";
import type { Event } from "#schema";

import styles from "../App.module.css";
import { hasCommand } from "./shortcuts";
import type { ReplyCitation } from "./reply-draft";

/** The cited passages sent with a reply. */
export function eventCitations(event: Event): Citation[] {
  const citations = event.data["citations"];
  if (event.kind !== "user.message" || !Array.isArray(citations)) return [];
  return citations.flatMap((citation) => citationSchema.safeParse(citation).data ?? []);
}

/** Puts the cursor in a new citation's comment, once it has rendered. */
export function focusCitation(id: string) {
  requestAnimationFrame(() =>
    document.querySelector<HTMLInputElement>(`[data-citation="${id}"]`)?.focus(),
  );
}

export function citationCount(count: number): string {
  return `${count} ${count === 1 ? "citation" : "citations"}`;
}

/** Citations waiting to be sent, each with room for a comment. */
export function CitationChips({
  citations,
  answering,
  disabled,
  onChange,
  onSend,
}: {
  citations: ReplyCitation[];
  answering: boolean;
  disabled: boolean;
  onChange: (next: ReplyCitation[]) => void;
  onSend: () => void;
}) {
  if (citations.length === 0) return null;
  return (
    <div className={styles.commentDraft}>
      <ul className={styles.citationChips} aria-label="Citations in this reply">
        {citations.map((citation, index) => (
          <li key={citation.id}>
            <blockquote title={citation.excerpt}>{citation.excerpt}</blockquote>
            <input
              type="text"
              data-citation={citation.id}
              aria-label={`Comment on citation ${index + 1}`}
              placeholder="Add a comment (optional)"
              maxLength={10_000}
              value={citation.comment ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  citations.map((item) =>
                    item.id === citation.id ? { ...item, comment: event.target.value } : item,
                  ),
                )
              }
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                // Enter alone would submit the reply.
                event.preventDefault();
                event.stopPropagation();
                if (hasCommand(event.nativeEvent)) onSend();
                else event.currentTarget.form?.querySelector("textarea")?.focus();
              }}
            />
            <button
              type="button"
              className={styles.iconButton}
              aria-label={`Remove citation ${index + 1}`}
              title="Remove"
              disabled={disabled}
              onClick={() => onChange(citations.filter(({ id }) => id !== citation.id))}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {answering && (
        <p className={styles.help}>
          An answer can’t include citations. They stay for your next reply.
        </p>
      )}
    </div>
  );
}

/** Citations in a sent reply. */
export function CitationCards({ citations }: { citations: Citation[] }) {
  if (citations.length === 0) return null;
  return (
    <ul className={styles.commentCards} aria-label="Citations">
      {citations.map(({ excerpt, comment }, index) => (
        <li key={index}>
          <details>
            <summary className={styles.citationSummary}>{excerpt}</summary>
            <pre className={styles.citationExcerpt}>{excerpt}</pre>
          </details>
          {comment && <p>{comment}</p>}
        </li>
      ))}
    </ul>
  );
}
