import { useId, useState, type CSSProperties, type KeyboardEvent } from "react";

import styles from "../App.module.css";
import { colorSchemes, interfaceStyles, resolveTheme } from "../theme/themes";
import type { ThemeState } from "../theme/use-theme";
import type { ModsState } from "../mods/use-mods";
import { ModsSettings } from "../mods/ModsSettings";
import { Modal } from "./Modal";
import { ShortcutsPanel } from "./ShortcutsPanel";
import { AboutPanel } from "./AboutPanel";
import { AgentsSettings } from "./AgentsSettings";
import { FeedbackPanel } from "./FeedbackPanel";
import { BoardSettings } from "./BoardSettings";
import { GeneralSettings } from "./GeneralSettings";
import { NotificationsSettings } from "./NotificationsSettings";
import { ProjectsSettings } from "./ProjectsSettings";
import { errorMessage } from "./task-display";
import type { ConversationWidth } from "./preferences";
import type { BoardState } from "./use-board";
import type { ToastDurationState } from "../toasts/use-toast-duration";

const settingsPages = [
  ["general", "General"],
  ["board", "Board"],
  ["projects", "Projects"],
  ["agents", "Models"],
  ["appearance", "Appearance"],
  ["notifications", "Notifications"],
  ["mods", "Mods"],
  ["shortcuts", "Keybinds"],
  ["experimental", "Experimental"],
  ["about", "About"],
  ["feedback", "Feedback"],
] as const;

export type SettingsPage = (typeof settingsPages)[number][0];

export function SettingsDialog({
  board,
  theme,
  mods,
  toastDuration,
  page,
  onPageChange,
  onOpenDocumentation,
  onEditBoard,
  onClose,
}: {
  board: BoardState;
  theme: ThemeState;
  mods: ModsState;
  toastDuration: ToastDurationState;
  page: SettingsPage;
  onPageChange: (page: SettingsPage) => void;
  onOpenDocumentation: (() => Promise<void>) | undefined;
  onEditBoard: () => void;
  onClose: () => void;
}) {
  const [openingDocumentation, setOpeningDocumentation] = useState(false);
  const id = useId();
  const pageIndex = settingsPages.findIndex(([key]) => key === page);
  const navigationDisabled = mods.busy || openingDocumentation;

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (navigationDisabled) return;
    const last = settingsPages.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowUp":
        next = pageIndex === 0 ? last : pageIndex - 1;
        break;
      case "ArrowDown":
        next = pageIndex === last ? 0 : pageIndex + 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next]?.focus();
    onPageChange(settingsPages[next]![0]);
  }

  return (
    <Modal
      title="Settings"
      busy={board.busy || mods.busy || openingDocumentation}
      onClose={onClose}
      className={styles.settingsModal}
    >
      <div className={styles.settingsLayout}>
        <div
          className={styles.settingsSidebar}
          role="tablist"
          aria-label="Settings pages"
          aria-orientation="vertical"
          onKeyDown={navigate}
        >
          {settingsPages.map(([key, label]) => (
            <button
              key={key}
              id={`${id}-${key}`}
              type="button"
              role="tab"
              disabled={navigationDisabled}
              aria-controls={`${id}-panel`}
              aria-selected={page === key}
              tabIndex={page === key ? 0 : -1}
              className={key === "about" ? styles.settingsSectionStart : undefined}
              onClick={() => onPageChange(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          key={page}
          id={`${id}-panel`}
          className={styles.settingsPanel}
          role="tabpanel"
          aria-labelledby={`${id}-${page}`}
          tabIndex={0}
        >
          <h3 className={styles.settingsPageTitle}>{settingsPages[pageIndex]?.[1]}</h3>
          {page === "general" && <GeneralSettings board={board} />}
          {page === "board" && <BoardSettings layout={board.layout} onEdit={onEditBoard} />}
          {page === "projects" && <ProjectsSettings />}
          {page === "agents" && <AgentsSettings board={board} />}
          {page === "appearance" && <Appearance theme={theme} board={board} />}
          {page === "notifications" && <NotificationsSettings duration={toastDuration} />}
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
        </div>
      </div>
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

function Appearance({ theme, board }: { theme: ThemeState; board: BoardState }) {
  const [error, setError] = useState<string | null>(null);
  const colorSchemeName = useId();

  function choose(change: Parameters<ThemeState["chooseAppearance"]>[0]) {
    setError(null);
    theme.chooseAppearance(change).catch((reason) => setError(errorMessage(reason)));
  }

  return (
    <div className={styles.form}>
      <label>
        Interface style
        <select
          value={theme.appearance.styleId}
          disabled={!theme.ready}
          onChange={(event) => choose({ styleId: event.target.value })}
        >
          {Object.values(interfaceStyles).map((style) => (
            <option key={style.id} value={style.id}>
              {style.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Conversation width
        <select
          value={board.conversationWidth}
          disabled={board.loading || board.busy}
          onChange={(event) => {
            setError(null);
            board
              .saveConversationWidth(event.target.value as ConversationWidth)
              .catch((reason) => setError(errorMessage(reason)));
          }}
        >
          <option value="narrow">Narrow</option>
          <option value="standard">Standard</option>
          <option value="wide">Wide</option>
          <option value="full">Full width</option>
        </select>
        <small>The widest the text in a task’s conversation gets.</small>
      </label>
      <fieldset className={styles.colorSchemes} disabled={!theme.ready}>
        <legend>Color scheme</legend>
        <div className={styles.themeGrid}>
          {colorSchemes.map((item) => {
            const { vars, flags } = resolveTheme(item, theme.interfaceStyle);
            return (
              <label key={item.id} className={styles.themeOption}>
                <input
                  className={styles.themeRadio}
                  type="radio"
                  name={colorSchemeName}
                  value={item.id}
                  checked={theme.appearance.id === item.id}
                  onChange={() => choose({ id: item.id })}
                />
                <span
                  className={styles.themePreview}
                  style={vars as CSSProperties}
                  aria-hidden="true"
                  {...flags}
                >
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
              </label>
            );
          })}
        </div>
      </fieldset>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}
