import { useState } from "react";

import { formatReference, type Reference } from "../../../shared/task-references";
import styles from "../App.module.css";
import { CopyIcon } from "./icons";
import { errorMessage } from "./task-display";
import { referenceLabel } from "./TaskReferences";

/** Copies the full reference to a task or epic, which links to it from prompts and replies. */
export function CopyReferenceButton({
  reference,
  onError,
}: {
  reference: Reference;
  onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const text = formatReference(reference);
  return (
    <button
      type="button"
      className={styles.taskReference}
      aria-label={`Copy ${reference.kind} reference`}
      title={copied ? "Copied!" : text}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          (reason: unknown) => onError(errorMessage(reason)),
        );
      }}
    >
      <span>{copied ? "Copied" : referenceLabel(reference)}</span>
      <CopyIcon />
    </button>
  );
}
