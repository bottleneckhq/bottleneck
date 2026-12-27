import styles from "../App.module.css";
import {
  searchProviders,
  type SearchAgent,
  type SearchProvider,
} from "../../../shared/agent-search";
import { providerVisible } from "./agent-visibility";
import { searchAgent } from "./preferences";
import { providerLabels } from "./task-display";
import { useCachedAgentCatalog } from "./use-agent-catalog";
import type { BoardState } from "./use-board";

const smallModels: Record<SearchProvider, string> = { claude: "Haiku", codex: "Luna" };
const optionValue = ({ provider, model }: SearchAgent) =>
  model ? `${provider}:${model}` : provider;

/** Chooses the agent that search can ask to find tasks by meaning. */
export function AgentSearchSetting({
  board,
  onError,
}: {
  board: BoardState;
  onError: (reason: unknown) => void;
}) {
  const catalogs = {
    claude: useCachedAgentCatalog(providerVisible(board.visibility, "claude") ? "claude" : null),
    codex: useCachedAgentCatalog(providerVisible(board.visibility, "codex") ? "codex" : null),
  };
  const saved = board.agentSearch;
  const groups = searchProviders
    .filter(
      (provider) => providerVisible(board.visibility, provider) || saved?.provider === provider,
    )
    .map((provider) => {
      const options = [
        { model: null as string | null, label: `Newest ${smallModels[provider]}` },
        ...(catalogs[provider]?.models ?? []).map(({ id, label }) => ({ model: id, label })),
      ];
      // The CLI may no longer list the saved model, or may not have answered yet.
      if (saved?.provider === provider && !options.some(({ model }) => model === saved.model))
        options.push({ model: saved.model, label: saved.model! });
      return { provider, options };
    });
  const automatic = searchAgent(null, board.defaults, board.visibility)?.provider;
  const automaticLabel = automatic
    ? `${providerLabels[automatic]} ${smallModels[automatic]}`
    : "off";
  return (
    <div className={styles.agentSettingsCard}>
      <label className={styles.limitField}>
        <span className={styles.agentModeText}>
          <span>Agent search</span>
          <small>
            Lets ⌘K ask an agent to find tasks by meaning. Each search you ask for sends your task
            titles and the start of their prompts to it. Automatic follows your default agent when
            that’s Claude or Codex.
          </small>
        </span>
        <select
          className={styles.agentSearchSelect}
          aria-label="Agent search"
          disabled={board.loading || board.busy}
          value={!saved ? "automatic" : saved.provider ? optionValue(saved) : "off"}
          onChange={(event) => {
            const { value } = event.target;
            const [provider, ...model] = value.split(":");
            const next =
              value === "automatic"
                ? null
                : value === "off"
                  ? { provider: null }
                  : { provider: provider as SearchProvider, model: model.join(":") || null };
            void board.saveAgentSearch(next).catch(onError);
          }}
        >
          <option value="automatic">Automatic ({automaticLabel})</option>
          <option value="off">Off</option>
          {groups.map(({ provider, options }) => (
            <optgroup key={provider} label={providerLabels[provider]}>
              {options.map(({ model, label }) => (
                <option key={model ?? ""} value={optionValue({ provider, model })}>
                  {label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
    </div>
  );
}
