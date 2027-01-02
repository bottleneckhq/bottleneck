import { useEffect, useState } from "react";

import styles from "../App.module.css";
import type { TerminalTracking } from "../../../shared/ipc";
import { errorMessage } from "./task-display";

export function TerminalTrackingCard({
  tracking,
  changing,
  onChange,
}: {
  /** Null until it has been read. */
  tracking: TerminalTracking | null;
  changing: boolean;
  onChange: (enabled: boolean) => void;
}) {
  const blocked = tracking?.blocked;
  return (
    <div className={styles.agentSettingsCard}>
      <label className={styles.limitField}>
        <span className={styles.agentModeText}>
          <span>Track terminal sessions</span>
          <small>
            Show Claude Code and Codex sessions from your own terminal on the board. This installs
            Bottleneck’s command-line tool if needed and adds hooks to their settings. Restart
            sessions that are already open. Codex asks you to trust the hooks first.
          </small>
          {blocked && (
            <small>
              {blocked.reason}{" "}
              {blocked.help && (
                <a href={blocked.help.url} target="_blank" rel="noreferrer">
                  {blocked.help.label}
                </a>
              )}
            </small>
          )}
          {changing && <small role="status">Updating…</small>}
        </span>
        <input
          id="terminal-tracking"
          aria-label="Track terminal sessions"
          type="checkbox"
          role="switch"
          className={styles.switch}
          checked={tracking?.enabled ?? false}
          disabled={!tracking || changing || Boolean(blocked)}
          onChange={(event) => onChange(event.target.checked)}
        />
      </label>
    </div>
  );
}

export function TerminalTrackingSettings() {
  const [tracking, setTracking] = useState<TerminalTracking | null>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void window.bottleneck.terminalTracking().then(
      (next) => mounted && setTracking(next),
      (reason) => mounted && setError(errorMessage(reason)),
    );
    return () => {
      mounted = false;
    };
  }, []);

  async function change(enabled: boolean) {
    setChanging(true);
    setError(null);
    try {
      setTracking(await window.bottleneck.terminalTracking(enabled));
    } catch (reason) {
      setError(errorMessage(reason));
      // A failure can leave part of the change made, so show what is true now.
      await window.bottleneck.terminalTracking().then(setTracking, () => {});
    } finally {
      setChanging(false);
    }
  }

  return (
    <>
      <TerminalTrackingCard
        tracking={tracking}
        changing={changing}
        onChange={(enabled) => void change(enabled)}
      />
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </>
  );
}
