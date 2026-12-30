import { useEffect, useState } from "react";

import styles from "../App.module.css";
import { CheckIcon, CopyIcon } from "./icons";
import detail from "./TaskDetail.module.css";

/** Copies a response's Markdown source, so links and task references still work where pasted. */
export function CopyResponseButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2_000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={`${styles.iconButton} ${detail.responseAction}`}
      aria-label="Copy response"
      title={
        state === "copied" ? "Copied!" : state === "failed" ? "Couldn't copy" : "Copy response"
      }
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => setState("copied"),
          () => setState("failed"),
        );
      }}
    >
      {state === "copied" ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
