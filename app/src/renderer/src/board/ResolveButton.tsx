import { useId, useRef, useState } from "react";

import type { MergeAgent, ResolveTurn } from "../../../shared/ipc";
import styles from "../App.module.css";
import { RefreshModelsButton, AgentFields } from "./TaskFields";
import { catalogModelLabel, defaultEffort } from "./agent-catalog";
import { ChevronIcon } from "./icons";
import { initialDefaults } from "./preferences";
import { providerLabels } from "./task-display";
import { useAgentCatalog } from "./use-agent-catalog";
import { useCloseOnFrameFocus } from "./use-close-on-frame-focus";

const tokens = new Intl.NumberFormat("en", { notation: "compact", maximumSignificantDigits: 2 });

/** The turn the dialog starts with: the task's own, or a new session when that saves a reread. */
export const suggestedTurn = ({ model, effort, suggestNewSession }: MergeAgent): ResolveTurn => ({
  newSession: suggestNewSession,
  model,
  effort,
});

/** What to send with the approval: nothing when the turn is the task's usual one. */
export function changedTurn(agent: MergeAgent, turn: ResolveTurn): ResolveTurn | undefined {
  const usual = !turn.newSession && turn.model === agent.model && turn.effort === agent.effort;
  return usual ? undefined : turn;
}

/**
 * **Resolve with agent** with a dropdown that changes the session, model, and effort of that one
 * turn, and a line saying what is picked.
 */
export function ResolveButton({
  agent,
  turn,
  onChange,
  disabled,
}: {
  agent: MergeAgent;
  turn: ResolveTurn;
  onChange: (turn: ResolveTurn) => void;
  disabled: boolean;
}) {
  const discovery = useAgentCatalog(agent.provider);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const summaryId = useId();
  useCloseOnFrameFocus(menu, open);
  const size = agent.contextTokens === null ? null : tokens.format(agent.contextTokens);
  const summary = [
    turn.newSession ? "New session" : "Current session",
    catalogModelLabel(discovery.catalog, turn.model) ?? providerLabels[agent.provider],
    turn.effort || defaultEffort(discovery.catalog, turn.model) || "default effort",
  ].join(" · ");
  return (
    <>
      <span id={summaryId} className={`${styles.help} ${styles.resolveSummary}`}>
        {summary}
      </span>
      <div
        className={styles.splitButton}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !open || event.nativeEvent.isComposing) return;
          // Only the dropdown closes, not the dialog around it.
          event.preventDefault();
          menu.current?.hidePopover();
        }}
      >
        <button className={styles.primary} disabled={disabled} aria-describedby={summaryId}>
          Resolve with agent
        </button>
        <button
          type="button"
          className={styles.primary}
          popoverTarget={menuId}
          aria-haspopup="dialog"
          aria-label="Resolve options"
          title="Choose the session, model, and effort"
        >
          <ChevronIcon />
        </button>
        <div
          ref={menu}
          id={menuId}
          popover="auto"
          role="dialog"
          aria-label="Resolve options"
          tabIndex={-1}
          className={`${styles.agentMenu} ${styles.resolveMenu}`}
          onToggle={(event) => {
            const opened = event.newState === "open";
            setOpen(opened);
            if (!opened) return;
            discovery.refresh();
            menu.current?.querySelector("select")?.focus();
          }}
        >
          <div className={styles.agentMenuHeader}>
            <span>For this turn only</span>
            <RefreshModelsButton discovery={discovery} disabled={false} />
          </div>
          <div className={styles.preferences}>
            <label>
              Session
              <select
                value={turn.newSession ? "new" : "current"}
                onChange={(event) =>
                  onChange({ ...turn, newSession: event.target.value === "new" })
                }
              >
                <option value="current" disabled={!agent.canResume}>
                  Current{size && ` (${size} tokens)`}
                </option>
                <option value="new">New, clean context</option>
              </select>
            </label>
          </div>
          <AgentFields
            value={{
              provider: agent.provider,
              model: turn.model ?? "",
              effortLevel: turn.effort ?? "",
            }}
            onChange={(next) =>
              onChange({
                ...turn,
                model: next.model || null,
                effort: next.effortLevel || null,
              })
            }
            defaults={initialDefaults}
            discovery={discovery}
            allowDefault={false}
            agentFixed
          />
          <p className={styles.help}>
            {turn.newSession
              ? "A new session gets the request, recent messages, and the files to resolve, not the whole history."
              : turn.model !== agent.model
                ? "Another model rereads the whole session uncached. A new session avoids that."
                : agent.suggestNewSession
                  ? "The prompt cache has probably expired, so the whole session is reread."
                  : "It keeps everything the task’s agent knows."}{" "}
            Later replies go back to the task’s own session and model.
          </p>
        </div>
      </div>
    </>
  );
}
