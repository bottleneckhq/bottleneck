import { agentProviders, type AgentProvider } from "#schema";
import { useId, useState } from "react";

import styles from "../App.module.css";
import { permissionModes } from "../../../shared/permission-modes";
import { AgentSearchSetting } from "./AgentSearchSetting";
import { SwitchContextSetting } from "./SwitchContext";
import {
  configuredPermissionMode,
  hiddenModes,
  providerVisible,
  type AgentVisibility,
} from "./agent-visibility";
import { ChevronIcon } from "./icons";
import { errorMessage, providerLabels } from "./task-display";
import { useAgentCatalog } from "./use-agent-catalog";
import type { BoardState } from "./use-board";

export function AgentsSettings({ board }: { board: BoardState }) {
  const [error, setError] = useState<string | null>(null);
  async function save(next: AgentVisibility) {
    setError(null);
    try {
      await board.saveVisibility(next);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  return (
    <div className={styles.form}>
      <p className={styles.help}>
        Choose which agents, models, and permission modes appear in pickers. Changes save
        automatically. Use the agent selector in the toolbar to choose what runs new tasks. Saved
        selections stay visible until you change them.
      </p>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      <div className={styles.agentSettingsList}>
        {agentProviders.map((provider) => (
          <ProviderSettings
            key={provider}
            provider={provider}
            board={board}
            onSave={(next) => void save(next)}
          />
        ))}
      </div>
      <AgentSearchSetting board={board} onError={(reason) => setError(errorMessage(reason))} />
      <SwitchContextSetting onError={(reason) => setError(errorMessage(reason))} />
    </div>
  );
}

function ProviderSettings({
  provider,
  board,
  onSave,
}: {
  provider: AgentProvider;
  board: BoardState;
  onSave: (next: AgentVisibility) => void;
}) {
  const discovery = useAgentCatalog(provider);
  const visibility = board.visibility;
  const enabled = providerVisible(visibility, provider);
  const disabledModels = visibility.disabledModels[provider] ?? [];
  const models = discovery.catalog?.models ?? [];
  const savedModel =
    board.defaults.provider === provider
      ? board.defaults.model
      : board.defaults.providerDefaults?.[provider]?.model;
  const unverified = [...new Set([...disabledModels, ...(savedModel ? [savedModel] : [])])].filter(
    (id) => !models.some((model) => model.id === id),
  );
  const choices = [
    ...models,
    ...unverified.map((id) => ({ id, label: `${id} (saved, unverified)` })),
  ];
  const modes = permissionModes(provider);
  const disabledModes = hiddenModes(visibility, provider);
  const defaultMode = configuredPermissionMode(visibility, provider);
  const enabledModes = modes.filter((mode) => !disabledModes.includes(mode.id)).length;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"models" | "modes">("models");
  const panelId = useId();
  const label = providerLabels[provider];
  const enabledCount = choices.filter((model) => !disabledModels.includes(model.id)).length;
  return (
    <section className={styles.agentSettingsCard} aria-label={`${label} models`}>
      <div className={styles.agentSettingsHeader}>
        <button
          type="button"
          className={styles.agentSettingsSummary}
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
        >
          <ChevronIcon />
          <strong>{label}</strong>
          <span className={styles.agentSettingsCount}>
            {discovery.loading
              ? "Checking…"
              : choices.length
                ? `${enabledCount}/${choices.length} models`
                : "No models"}
            {modes.length > 0 && ` · ${enabledModes}/${modes.length} modes`}
          </span>
        </button>
        <input
          type="checkbox"
          role="switch"
          className={styles.switch}
          aria-label={`Show ${label}`}
          checked={enabled}
          disabled={board.busy}
          onChange={(event) =>
            onSave({
              ...visibility,
              disabledProviders: event.target.checked
                ? visibility.disabledProviders.filter((id) => id !== provider)
                : [...visibility.disabledProviders, provider],
            })
          }
        />
      </div>
      <div id={panelId} className={styles.agentSettingsPanel} hidden={!open}>
        <div
          className={`${styles.tabs} ${styles.agentSettingsTabs}`}
          role="tablist"
          aria-label={`${label} settings`}
        >
          {(
            [
              ["models", "Models"],
              ["modes", "Modes"],
            ] as const
          ).map(([id, text]) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`${panelId}-${id}-tab`}
              aria-controls={`${panelId}-${id}`}
              aria-selected={tab === id}
              className={styles.tab}
              onClick={() => setTab(id)}
            >
              {text}
            </button>
          ))}
        </div>
        <div
          id={`${panelId}-models`}
          role="tabpanel"
          aria-labelledby={`${panelId}-models-tab`}
          hidden={tab !== "models"}
        >
          {choices.length > 0 && (
            <ul className={styles.agentModelList}>
              {choices.map((model) => (
                <li key={model.id}>
                  <label className={styles.agentToggle}>
                    <span>{model.label}</span>
                    <input
                      type="checkbox"
                      role="switch"
                      className={styles.switch}
                      aria-label={`${label}: ${model.label}`}
                      checked={!disabledModels.includes(model.id)}
                      disabled={board.busy || !enabled}
                      onChange={(event) =>
                        onSave({
                          ...visibility,
                          disabledModels: {
                            ...visibility.disabledModels,
                            [provider]: event.target.checked
                              ? disabledModels.filter((id) => id !== model.id)
                              : [...disabledModels, model.id],
                          },
                        })
                      }
                    />
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.agentSettingsFooter}>
            <p className={styles.help} role="status">
              {discovery.loading
                ? "Checking available models…"
                : discovery.error ||
                  (!models.length
                    ? "No models reported by the agent."
                    : `${models.length} model choices.`)}
              {provider === "claude" && " Availability depends on your subscription."}
            </p>
            <button
              type="button"
              disabled={board.busy || discovery.loading}
              onClick={discovery.refresh}
            >
              {discovery.loading ? "Checking…" : discovery.error ? "Retry" : "Refresh models"}
            </button>
          </div>
        </div>
        <div
          id={`${panelId}-modes`}
          role="tabpanel"
          aria-labelledby={`${panelId}-modes-tab`}
          hidden={tab !== "modes"}
        >
          {modes.length > 0 && (
            <ul className={styles.agentModelList}>
              {modes.map((mode) => {
                const visible = !disabledModes.includes(mode.id);
                const isDefault = defaultMode === mode.id;
                return (
                  <li key={mode.id} className={styles.agentModeRow}>
                    <span className={styles.agentModeText}>
                      <span>{mode.label}</span>
                      <small>{mode.description}</small>
                    </span>
                    {provider !== "opencode" && (
                      <label className={styles.agentModeDefault}>
                        <input
                          type="checkbox"
                          aria-label={`Use ${mode.label} as the default for ${label}`}
                          checked={isDefault}
                          disabled={board.busy || !enabled || !visible}
                          onChange={(event) =>
                            onSave({
                              ...visibility,
                              defaultModes: {
                                ...visibility.defaultModes,
                                [provider]: event.target.checked ? mode.id : null,
                              },
                            })
                          }
                        />
                        Default
                      </label>
                    )}
                    <input
                      type="checkbox"
                      role="switch"
                      className={styles.switch}
                      aria-label={`Show ${label}: ${mode.label}`}
                      checked={visible}
                      // At least one mode stays visible so new tasks have a default.
                      disabled={board.busy || !enabled || (visible && enabledModes === 1)}
                      onChange={(event) =>
                        onSave({
                          ...visibility,
                          disabledModes: {
                            ...visibility.disabledModes,
                            [provider]: event.target.checked
                              ? disabledModes.filter((id) => id !== mode.id)
                              : [...disabledModes, mode.id],
                          },
                          ...(isDefault && {
                            defaultModes: { ...visibility.defaultModes, [provider]: null },
                          }),
                        })
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <div className={styles.agentSettingsFooter}>
            <p className={styles.help}>
              {provider === "opencode"
                ? "Choose OpenCode’s mode on each new task."
                : modes.length
                  ? "Check Default to preselect a mode for new tasks and drafts. Hidden modes leave mode pickers and Shift+Tab."
                  : `${label} has no native permission modes.`}
            </p>
            {modes[0] && (
              <a href={modes[0].documentationUrl} target="_blank" rel="noreferrer">
                Docs ↗
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
