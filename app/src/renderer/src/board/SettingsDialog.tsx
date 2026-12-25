import { useState, type CSSProperties } from "react";

import styles from "../App.module.css";
import { builtinThemes, resolveTheme } from "../theme/themes";
import type { ThemeState } from "../theme/use-theme";
import type { ModsState } from "../mods/use-mods";
import { ModsSettings } from "../mods/ModsSettings";
import { Modal } from "./Modal";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { AboutPanel } from "./AboutPanel";
import { AgentsSettings } from "./AgentsSettings";
import { FeedbackPanel } from "./FeedbackPanel";
import { GeneralSettings } from "./GeneralSettings";
import { errorMessage } from "./task-display";
import type { BoardState } from "./use-board";

export type SettingsPage =
  | "general"
  | "agents"
  | "appearance"
  | "mods"
  | "shortcuts"
  | "experimental"
  | "about"
  | "feedback";

export function SettingsDialog({
  board,
  theme,
  mods,
  page,
  onPageChange,
  onOpenDocumentation,
  onClose,
}: {
  board: BoardState;
  theme: ThemeState;
  mods: ModsState;
  page: SettingsPage;
  onPageChange: (page: SettingsPage) => void;
  onOpenDocumentation: (() => Promise<void>) | undefined;
  onClose: () => void;
}) {
  const [openingDocumentation, setOpeningDocumentation] = useState(false);
  return (
    <Modal
      title="Settings"
      busy={board.busy || mods.busy || openingDocumentation}
      onClose={onClose}
      wide
    >
      <div
        className={`${styles.tabs} ${styles.settingsTabs}`}
        role="tablist"
        aria-label="Settings pages"
      >
        {(
          [
            ["general", "General"],
            ["agents", "Models"],
            ["appearance", "Appearance"],
            ["mods", "Mods"],
            ["shortcuts", "Keybinds"],
            ["experimental", "Experimental"],
            ["about", "About"],
            ["feedback", "Feedback"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            disabled={mods.busy || openingDocumentation}
            aria-selected={page === id}
            className={styles.tab}
            onClick={() => onPageChange(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {page === "general" && <GeneralSettings />}
      {page === "agents" && <AgentsSettings board={board} />}
      {page === "appearance" && <Appearance theme={theme} />}
      {page === "mods" && (
        <ModsSettings
          mods={mods}
          onOpenDocumentation={
            onOpenDocumentation && !openingDocumentation && !board.busy
              ? async () => {
                  setOpeningDocumentation(true);
                  try {
                    await onOpenDocumentation();
                  } finally {
                    setOpeningDocumentation(false);
                  }
                }
              : undefined
          }
        />
      )}
      {page === "shortcuts" && <ShortcutsPanel journal={board.journalEnabled} />}
      {page === "experimental" && <ExperimentalSettings board={board} />}
      {page === "about" && <AboutPanel />}
      {page === "feedback" && <FeedbackPanel />}
    </Modal>
  );
}

function ExperimentalSettings({ board }: { board: BoardState }) {
  const [error, setError] = useState<string | null>(null);
  const switches = [
    {
      label: "Show warm cache indicators",
      description: "Show a flame beside the timestamp on board cards with a warm prompt cache.",
      checked: board.showWarmCacheIndicators,
      save: board.saveWarmCacheIndicators,
    },
    {
      label: "Show terminal indicators",
      description:
        "Show a terminal icon on task cards while their workspace has an open terminal pane.",
      checked: board.showTerminalIndicators,
      save: board.saveTerminalIndicators,
    },
    {
      label: "Show merge status",
      description: "Show a branch icon on worktree tasks. It turns green after merging.",
      checked: board.showMergeStatus,
      save: board.saveMergeStatus,
    },
    {
      label: "Enable journal",
      description: "Press ⌘J on any page to add a note to your journal.",
      checked: board.journalEnabled,
      save: board.saveJournalEnabled,
    },
  ];
  return (
    <div className={styles.form}>
      <div className={styles.agentSettingsCard}>
        {switches.map(({ label, description, checked, save }) => (
          <label key={label} className={styles.limitField}>
            <span className={styles.agentModeText}>
              <span>{label}</span>
              <small>{description}</small>
            </span>
            <input
              type="checkbox"
              role="switch"
              className={styles.switch}
              aria-label={label}
              checked={checked}
              disabled={board.loading || board.busy}
              onChange={(event) => {
                setError(null);
                void save(event.target.checked).catch((reason) => setError(errorMessage(reason)));
              }}
            />
          </label>
        ))}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}

function Appearance({ theme }: { theme: ThemeState }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className={styles.form}>
      <p className={styles.help}>Choose how Bottleneck looks. Themes apply right away.</p>
      <div className={styles.themeGrid} role="radiogroup" aria-label="Theme">
        {builtinThemes.map((item) => {
          const { vars, flags } = resolveTheme(item);
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={theme.themeId === item.id}
              className={styles.themeOption}
              onClick={() => {
                setError(null);
                theme.chooseTheme(item.id).catch((reason) => setError(errorMessage(reason)));
              }}
            >
              <span className={styles.themePreview} style={vars as CSSProperties} {...flags}>
                <span className={styles.previewColumn}>
                  <span className={styles.previewCard}>
                    <span className={styles.previewLine} />
                    <span className={styles.previewDots}>
                      <span style={{ background: "var(--status-working)" }} />
                      <span style={{ background: "var(--status-needs-input)" }} />
                      <span style={{ background: "var(--status-done)" }} />
                    </span>
                  </span>
                  <span className={styles.previewCard}>
                    <span className={styles.previewLine} />
                  </span>
                </span>
                <span className={styles.previewButton}>Aa</span>
              </span>
              <span className={styles.themeName}>{item.name}</span>
            </button>
          );
        })}
      </div>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
