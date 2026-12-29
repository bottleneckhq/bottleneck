import { useEffect, useState } from "react";

import { formatReference, type Reference } from "../../../shared/task-references";
import styles from "../App.module.css";
import { CheckIcon, CopyIcon } from "./icons";
import { errorMessage } from "./task-display";
import { referenceLabel } from "./TaskReferences";

/** Copies the full reference to a task or epic, which links to it from prompts and replies. */
export function CopyReferenceButton({
  reference,
  iconOnly = false,
  onError,
}: {
  reference: Reference;
  /** Leaves out the short label, such as `Task 123455`. Its tooltip still names it. */
  iconOnly?: boolean;
  onError: (message: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const text = formatReference(reference);
  const label = referenceLabel(reference);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={iconOnly ? styles.iconButton : styles.taskReference}
      aria-label={`Copy ${reference.kind} reference`}
      title={copied ? "Copied!" : iconOnly ? `Copy ${label}` : text}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          (reason: unknown) => onError(errorMessage(reason)),
        );
      }}
    >
      {!iconOnly && <span>{copied ? "Copied" : label}</span>}
      {copied ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
