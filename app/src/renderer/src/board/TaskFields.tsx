import { agentProviders, agentProviderSchema, type AgentProvider } from "#schema";

import { claudeModelVersion } from "../../../shared/claude-models";
import styles from "../App.module.css";
import { modelVisible, providerVisible, useAgentVisibility } from "./agent-visibility";
import { providerLabels } from "./task-display";
import type { AgentDefaults } from "./preferences";
import { useId } from "react";
import { defaultEffort, effortAfterModelChange, selectedModel } from "./agent-catalog";
import { RefreshIcon } from "./icons";
import type { AgentDiscovery } from "./use-agent-catalog";
import type { AgentDraft } from "./task-draft";

/** Reloads the models in `AgentFields`. Share one `discovery` with both. */
export function RefreshModelsButton({
  discovery,
  disabled = false,
}: {
  discovery: AgentDiscovery;
  disabled?: boolean;
}) {
  const label = discovery.error ? "Retry model discovery" : "Refresh models";
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label={label}
      title={label}
      disabled={disabled || discovery.loading}
      onClick={discovery.refresh}
    >
      <RefreshIcon className={discovery.loading ? styles.spinning : undefined} />
    </button>
  );
}

export function AgentFields({
  value,
  onChange,
  defaults,
  discovery,
  allowDefault = true,
  movableTo,
  modelLocked = false,
  agentFixed = false,
}: {
  value: AgentDraft;
  onChange: (next: AgentDraft) => void;
  defaults: AgentDefaults;
  /** The catalog of the agent in `value`, or of the default agent when it has none. */
  discovery: AgentDiscovery;
  allowDefault?: boolean;
  /** The agents a started task can use. Any agent can start one. */
  movableTo?: readonly AgentProvider[] | undefined;
  modelLocked?: boolean;
  /** Offers only the model and effort of the agent in `value`. */
  agentFixed?: boolean;
}) {
  const visibility = useAgentVisibility();
  const field = (name: keyof AgentDraft, text: string) => onChange({ ...value, [name]: text });
  const provider = agentProviderSchema.parse(value.provider || defaults.provider);
  const statusId = useId();
  const inheritDefaults = allowDefault && (!value.provider || value.provider === defaults.provider);
  const inheritedModel = inheritDefaults ? defaults.model : null;
  const inheritedEffort = inheritDefaults ? defaults.effortLevel : null;
  const model = selectedModel(discovery.catalog, value.model || inheritedModel);
  const modelEffort = defaultEffort(discovery.catalog, value.model || inheritedModel);
  const allModels = discovery.catalog?.models ?? [];
  // With no model chosen and none reported as default, offer the shared default's levels.
  const efforts =
    model?.supportedEfforts ??
    (value.model || inheritedModel
      ? []
      : (allModels.find((option) => option.defaultEffort === modelEffort)?.supportedEfforts ?? []));
  // Without an inherit option, show the value the CLI will actually use instead of a blank.
  const shownEffort = value.effortLevel || (allowDefault ? "" : (modelEffort ?? ""));
  const models = allModels.filter((option) => modelVisible(visibility, provider, option.id));
  // Claude can report one version with or without its release date.
  const listed = (id: string) =>
    models.find((option) => option.id === id) ??
    models.find((option) => option.label === selectedModel(discovery.catalog, id)?.label);
  const shownModel = value.model
    ? (listed(value.model)?.id ?? value.model)
    : allowDefault
      ? ""
      : (model?.id ?? "");
  const savedModels = [
    ...new Set(
      [value.model, inheritedModel].filter(
        (saved): saved is string => Boolean(saved) && !listed(saved!),
      ),
    ),
  ];
  return (
    <div className={styles.preferences}>
      {!agentFixed && (
        <label>
          Agent
          <select
            name="provider"
            disabled={modelLocked}
            value={value.provider}
            onChange={(event) =>
              onChange({ provider: event.target.value, model: "", effortLevel: "" })
            }
          >
            {allowDefault && (
              <option value="">App default ({providerLabels[defaults.provider]})</option>
            )}
            {agentProviders
              .filter((option) => providerVisible(visibility, option) || option === provider)
              .map((option) => {
                const movable = !movableTo || movableTo.includes(option);
                const visible = providerVisible(visibility, option);
                return (
                  <option key={option} value={option} disabled={!visible || !movable}>
                    {providerLabels[option]}
                    {!visible ? " (disabled)" : !movable ? " (new tasks only)" : ""}
                  </option>
                );
              })}
          </select>
        </label>
      )}
      <label>
        Model
        <select
          name="model"
          disabled={modelLocked}
          value={shownModel}
          onChange={(event) => {
            onChange({
              ...value,
              model: event.target.value,
              effortLevel: effortAfterModelChange(
                discovery.catalog,
                event.target.value || inheritedModel,
                value.effortLevel,
              ),
            });
          }}
          aria-describedby={statusId}
        >
          {!shownModel && (
            <option value="">
              {inheritedModel
                ? `App default (${model?.label ?? inheritedModel})`
                : model
                  ? `CLI default (${model.label})`
                  : "CLI default"}
            </option>
          )}
          {models.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
              {option.isDefault ? " (recommended)" : ""}
            </option>
          ))}
          {savedModels.map((saved) => (
            <option key={saved} value={saved} disabled={!modelVisible(visibility, provider, saved)}>
              {claudeModelVersion(saved)?.label ?? saved}
              {!modelVisible(visibility, provider, saved)
                ? " (disabled)"
                : claudeModelVersion(saved)
                  ? " (saved)"
                  : " (saved, unverified)"}
            </option>
          ))}
        </select>
        <span id={statusId} className={styles.help} role="status">
          {discovery.loading
            ? "Checking available models…"
            : discovery.error ||
              (models.length
                ? `${models.length} model choices`
                : "No models reported by the agent.")}
        </span>
      </label>
      <label>
        Effort
        <select
          name="effortLevel"
          value={shownEffort}
          onChange={(event) => field("effortLevel", event.target.value)}
        >
          {!shownEffort && (
            <option value="">
              {inheritedEffort
                ? `App default (${inheritedEffort})`
                : modelEffort
                  ? `CLI default (${modelEffort})`
                  : "CLI default"}
            </option>
          )}
          {value.effortLevel && !efforts.includes(value.effortLevel) && (
            <option value={value.effortLevel}>{value.effortLevel} (saved)</option>
          )}
          {efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effort}
            </option>
          ))}
        </select>
        {!efforts.length && (
          <span className={styles.help}>No effort options reported for this model.</span>
        )}
      </label>
    </div>
  );
}
