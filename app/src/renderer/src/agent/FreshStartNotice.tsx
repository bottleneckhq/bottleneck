import { useEffect, useState } from "react";

import app from "../App.module.css";
import styles from "./agent.module.css";

/** Overrides whether the next message resumes the provider session. */
export type ContextChoice = "new" | "full";

const tokens = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 3 });

/** Whether `time` has come, updating when it does. */
export function useTimeReached(time: number | null): boolean {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (time === null) return;
    const update = () => setNow(Date.now());
    update();
    const remaining = time - Date.now();
    if (remaining <= 0) return;
    const timer = window.setTimeout(update, remaining + 1);
    return () => window.clearTimeout(timer);
  }, [time]);
  return time !== null && now >= time;
}

/** What the next message does to Bot's context, when it won't simply continue, and the way back. */
export function FreshStartNotice({
  choice,
  cold,
  contextTokens,
  onChange,
}: {
  choice: ContextChoice | null;
  /** The session's cache has expired, so by default the next message starts a new one. */
  cold: boolean;
  contextTokens: number | null;
  onChange: (choice: ContextChoice | null) => void;
}) {
  if (choice === null && !cold) return null;
  const size =
    contextTokens === null ? "the full context" : `about ${tokens.format(contextTokens)} tokens`;
  const [text, action, next] =
    choice === "new"
      ? ["Your next message starts a new topic. Bot keeps the recent messages.", "Cancel", null]
      : choice === "full"
        ? [`Your next message resends ${size}.`, "Start fresh", null]
        : [
            `After this break, Bot starts fresh with the recent messages instead of resending ${size}.`,
            "Keep full context",
            "full" as const,
          ];
  return (
    <div className={styles.freshStart}>
      <p className={app.help} role="status">
        {text}
      </p>
      <button type="button" className={app.textButton} onClick={() => onChange(next)}>
        {action}
      </button>
    </div>
  );
}
