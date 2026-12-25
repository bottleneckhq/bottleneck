import { MAX_ATTACHMENTS } from "#api";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";

import styles from "../App.module.css";
import {
  attachmentPreview,
  carriesFiles,
  droppedFiles,
  uploadImage,
  type Upload,
} from "./image-attachments";
import { errorMessage } from "./task-display";

export type ImagePreview = { src: string; filename: string; trigger: HTMLButtonElement };

/** Drop or paste images onto the element that spreads `handlers`. */
export function useImageAttachments(
  attached: number,
  onAttach: (upload: Upload) => void,
  disabled = false,
) {
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const depth = useRef(0);

  async function add(files: File[]) {
    setError(null);
    const room = Math.max(0, MAX_ATTACHMENTS - attached - uploading);
    if (files.length > room) setError(`Attach up to ${MAX_ATTACHMENTS} images to one message.`);
    const accepted = files.slice(0, room);
    setUploading((count) => count + accepted.length);
    await Promise.all(
      accepted.map(async (file) => {
        try {
          onAttach(await uploadImage(file));
        } catch (reason) {
          setError(errorMessage(reason));
        } finally {
          setUploading((count) => count - 1);
        }
      }),
    );
  }

  return {
    uploading: uploading > 0,
    dragging,
    error,
    handlers: {
      onPaste(event: ClipboardEvent) {
        const files = droppedFiles(event.clipboardData);
        if (disabled || files.length === 0) return;
        event.preventDefault();
        void add(files);
      },
      onDragEnter(event: DragEvent) {
        if (disabled || !carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        depth.current++;
        setDragging(true);
      },
      onDragOver(event: DragEvent) {
        if (disabled || !carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragLeave(event: DragEvent) {
        if (!carriesFiles(event.dataTransfer)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setDragging(false);
      },
      onDrop(event: DragEvent) {
        if (!carriesFiles(event.dataTransfer)) return;
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        if (!disabled) void add(droppedFiles(event.dataTransfer));
      },
    },
  };
}

function Thumbnail({
  id,
  filename,
  onPreview,
}: {
  id: string;
  filename: string;
  onPreview?: ((image: ImagePreview) => void) | undefined;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    attachmentPreview(id).then(
      (preview) => {
        if (active) setSrc(preview);
      },
      () => {
        if (active) setMissing(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id]);
  if (missing) return <span className={styles.attachmentMissing}>{filename}</span>;
  if (!src) return <span className={styles.pillSpinner} />;
  if (!onPreview) return <img src={src} alt={filename} />;
  return (
    <button
      type="button"
      className={styles.attachmentThumbnail}
      aria-label={`Enlarge ${filename}`}
      aria-haspopup="dialog"
      onClick={(event) => onPreview({ src, filename, trigger: event.currentTarget })}
    >
      <img src={src} alt="" />
    </button>
  );
}

/** Image thumbnails; `onRemove` adds a remove button to each. */
export function AttachmentList({
  attachments,
  onRemove,
  onPreview,
  uploading = false,
}: {
  attachments: { id: string; filename: string }[];
  onRemove?: ((id: string) => void) | undefined;
  onPreview?: ((image: ImagePreview) => void) | undefined;
  uploading?: boolean;
}) {
  if (attachments.length === 0 && !uploading) return null;
  return (
    <ul className={styles.attachments} aria-label="Attached images">
      {attachments.map((attachment) => (
        <li key={attachment.id} title={attachment.filename}>
          <Thumbnail {...attachment} onPreview={onPreview} />
          {onRemove && (
            <button
              type="button"
              className={styles.attachmentRemove}
              aria-label={`Remove ${attachment.filename}`}
              title="Remove"
              onClick={() => onRemove(attachment.id)}
            >
              ×
            </button>
          )}
        </li>
      ))}
      {uploading && (
        <li role="status" aria-label="Attaching image">
          <span className={styles.pillSpinner} />
        </li>
      )}
    </ul>
  );
}
