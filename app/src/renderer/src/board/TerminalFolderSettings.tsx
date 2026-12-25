import { useEffect, useRef, useState } from "react";

import styles from "../App.module.css";
import { api } from "../api";
import {
  defaultTerminalFolder,
  readTerminalFolder,
  terminalFolderKey,
  validTerminalFolder,
} from "../../../shared/terminal";
import { errorMessage } from "./task-display";

const identity = { scope: "app", projectId: null, key: terminalFolderKey } as const;

export function TerminalFolderSettings() {
  const [folder, setFolder] = useState(defaultTerminalFolder);
  const [loaded, setLoaded] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = useRef(defaultTerminalFolder);

  useEffect(() => {
    let mounted = true;
    void api
      .call("settings.get", identity)
      .then(({ setting }) => {
        if (!mounted) return;
        saved.current = readTerminalFolder(setting?.value);
        setFolder(saved.current);
        setLoaded(true);
      })
      .catch((reason) => {
        if (mounted) setError(errorMessage(reason));
      });
    return () => {
      mounted = false;
    };
  }, []);

  async function save(text: string) {
    const next = text.trim() || defaultTerminalFolder;
    setFolder(next);
    setError(null);
    if (next === saved.current) return;
    if (!validTerminalFolder(next)) {
      setError("Enter a full folder path, or one that starts with ~/.");
      return;
    }
    // Leave the controls enabled: disabling Browse on blur would swallow the click that caused it.
    try {
      await api.call("settings.update", { ...identity, value: next });
      saved.current = next;
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function browse() {
    setPicking(true);
    try {
      const path = await window.bottleneck.pickFolder();
      if (path) await save(path);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setPicking(false);
    }
  }

  return (
    <>
      <div className={styles.agentSettingsCard}>
        <div className={styles.folderField}>
          <label htmlFor="terminal-folder" className={styles.agentModeText}>
            <span>Terminal starting folder</span>
            <small>Starting folder for new shells opened outside a task workspace.</small>
          </label>
          <div className={styles.pathRow}>
            <input
              id="terminal-folder"
              disabled={!loaded || picking}
              value={folder}
              placeholder={defaultTerminalFolder}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setFolder(event.target.value)}
              onBlur={() => void save(folder)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
            <button type="button" disabled={!loaded || picking} onClick={() => void browse()}>
              Browse…
            </button>
          </div>
        </div>
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </>
  );
}
