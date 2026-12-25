import { diffCommentSchema, type DiffComment } from "#api";
import type { Event } from "#schema";

import type { ReplyComment } from "../../../contract/mod/comments";
import styles from "../App.module.css";

const commentFile = ({ path, directory }: DiffComment) =>
  directory ? `${path} in ${directory}` : path;

/**
 * Where a comment points, such as `compare.ts 42–48`, or `api: compare.ts 42–48` in an extra
 * directory; lines of the old version say so.
 */
function commentPlace({ path, directory, start, end }: DiffComment): string {
  const from = `${start.side === "old" ? "old " : ""}${start.line}`;
  const to =
    start.side === end.side
      ? String(end.line)
      : `${end.side === "old" ? "old" : "new"} ${end.line}`;
  const lines = start.side === end.side && start.line === end.line ? from : `${from}–${to}`;
  return `${directory ? `${directory}: ` : ""}${path.slice(path.lastIndexOf("/") + 1)} ${lines}`;
}

/** The diff comments sent with a reply. */
export function eventComments(event: Event): DiffComment[] {
  const comments = event.data["comments"];
  if (event.kind !== "user.message" || !Array.isArray(comments)) return [];
  return comments.flatMap((comment) => diffCommentSchema.safeParse(comment).data ?? []);
}

/** Comments waiting to be sent, numbered so that the reply can refer to them. */
export function CommentChips({
  comments,
  answering,
  onRemove,
}: {
  comments: ReplyComment[];
  answering: boolean;
  onRemove?: ((id: string) => void) | undefined;
}) {
  if (comments.length === 0) return null;
  return (
    <div className={styles.commentDraft}>
      <ol className={styles.commentChips} aria-label="Code comments in this reply">
        {comments.map((comment, index) => (
          <li key={comment.id} title={`${commentFile(comment)}\n\n${comment.text}`}>
            <span className={styles.commentNumber}>{index + 1}</span>
            <span className={styles.commentPlace}>{commentPlace(comment)}</span>
            <span className={styles.commentPreview}>{comment.text}</span>
            {onRemove && (
              <button
                type="button"
                aria-label={`Remove comment ${index + 1}`}
                title="Remove"
                onClick={() => onRemove(comment.id)}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ol>
      {answering && (
        <p className={styles.help}>
          An answer can’t include comments. They stay for your next reply.
        </p>
      )}
    </div>
  );
}

/** Comments in a sent reply, each with the lines it was about. */
export function CommentCards({ comments }: { comments: DiffComment[] }) {
  if (comments.length === 0) return null;
  return (
    <ol className={styles.commentCards} aria-label="Code comments">
      {comments.map((comment, index) => (
        <li key={index}>
          <details>
            <summary title={commentFile(comment)}>
              <span className={styles.commentNumber}>{index + 1}</span>
              <span className={styles.commentPlace}>{commentPlace(comment)}</span>
            </summary>
            <pre>
              {comment.excerpt.split("\n").map((line, row) => (
                <span key={row} data-sign={line[0]}>
                  {line}
                  {"\n"}
                </span>
              ))}
            </pre>
          </details>
          <p>{comment.text}</p>
        </li>
      ))}
    </ol>
  );
}

export function commentCount(count: number): string {
  return `${count} code ${count === 1 ? "comment" : "comments"}`;
}
