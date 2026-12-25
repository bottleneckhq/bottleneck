import { agentProviderSchema, type AgentProvider } from "#schema";
import { useId, useRef, useState } from "react";

import styles from "../App.module.css";
import { AgentFields, RefreshModelsButton } from "./TaskFields";
import { catalogModelLabel, defaultEffort } from "./agent-catalog";
import { modelVisible } from "./agent-visibility";
import { hasProviderMark, ProviderMark } from "./icons";
import { initialDefaults, selectDefaultProvider, type AgentDefaults } from "./preferences";
import { errorMessage, providerLabels } from "./task-display";
import type { AgentDraft } from "./task-draft";
import { useAgentCatalog } from "./use-agent-catalog";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";
import type { BoardState } from "./use-board";

/**
 * A compact button showing the agent, model, and effort, with a dropdown below it to change
 * them. Each change applies at once. The dropdown is a popover, so a dialog can't clip it.
 */
export function AgentPicker({
  label,
  hint,
  value,
  onChange,
  disabled,
  error,
}: {
  /** What the agent is for; names the button and heads the dropdown. */
  label: string;
  /** Extra tooltip text. */
  hint?: string;
  value: AgentDraft & { provider: AgentProvider };
  onChange: (next: AgentDraft) => void;
  disabled: boolean;
  error?: string | null;
}) {
  const discovery = useAgentCatalog(value.provider);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const providerLabel = providerLabels[value.provider];
  const modelLabel = catalogModelLabel(discovery.catalog, value.model || null);
  const effortLabel =
    value.effortLevel || defaultEffort(discovery.catalog, value.model || null) || "default effort";

  useCloseOnFrameFocus(menu, open);

  return (
    <div
      className={styles.agentPicker}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open || event.nativeEvent.isComposing) return;
        // Only the dropdown closes, not the dialog or task detail around it.
        event.preventDefault();
        menu.current?.hidePopover();
      }}
    >
      <button
        type="button"
        className={styles.agentChip}
        popoverTarget={menuId}
        aria-haspopup="dialog"
        aria-label={[`${label}: ${providerLabel}`, modelLabel, effortLabel]
          .filter(Boolean)
          .join(", ")}
        title={[providerLabel, label, hint].filter(Boolean).join(" · ")}
        disabled={disabled}
      >
        <span className={styles.agentChipProvider}>
          {hasProviderMark(value.provider) ? (
            <ProviderMark provider={value.provider} />
          ) : (
            providerLabel
          )}
        </span>
        {modelLabel && <span>{modelLabel}</span>}
        <span>{effortLabel}</span>
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="dialog"
        aria-label={label}
        // Focusable so Escape still reaches this picker after a click on its background.
        tabIndex={-1}
        className={styles.agentMenu}
        onToggle={(event) => {
          const opened = event.newState === "open";
          setOpen(opened);
          if (!opened) return;
          discovery.refresh();
          menu.current?.querySelector("select")?.focus();
        }}
      >
        <div className={styles.agentMenuHeader}>
          <span>{label}</span>
          <RefreshModelsButton discovery={discovery} disabled={disabled} />
        </div>
        <fieldset className={styles.fields} disabled={disabled}>
          <AgentFields
            value={value}
            onChange={onChange}
            defaults={initialDefaults}
            discovery={discovery}
            allowDefault={false}
          />
        </fieldset>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/** The navbar's picker, which saves the app defaults that new tasks start with. */
export function DefaultAgentPicker({ board }: { board: BoardState }) {
  // Shown until the save finishes, so a choice never flashes back to the old one.
  const [saving, setSaving] = useState<AgentDefaults | null>(null);
  const [error, setError] = useState<string | null>(null);
  const defaults = saving ?? board.defaults;

  async function change(next: AgentDraft) {
    const provider = agentProviderSchema.parse(next.provider);
    let chosen: AgentDefaults;
    if (provider === defaults.provider) {
      chosen = { ...defaults, model: next.model || null, effortLevel: next.effortLevel || null };
    } else {
      chosen = selectDefaultProvider(defaults, provider);
      if (chosen.model && !modelVisible(board.visibility, provider, chosen.model))
        chosen = { ...chosen, model: null, effortLevel: null };
    }
    setSaving(chosen);
    setError(null);
    try {
      await board.saveDefaults(chosen);
    } catch (reason) {
      setError(errorMessage(reason));
    }
    setSaving(null);
  }

  return (
    <AgentPicker
      label="Agent for new tasks"
      hint="A cycles agents, M cycles models, and E cycles effort"
      value={{
        provider: defaults.provider,
        model: defaults.model ?? "",
        effortLevel: defaults.effortLevel ?? "",
      }}
      onChange={(next) => void change(next)}
      // Its own saves leave it enabled, so the open dropdown keeps its focus.
      disabled={board.loading || (board.busy && !saving)}
      error={error}
    />
  );
}
