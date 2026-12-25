import app from "../App.module.css";
import { BotIcon } from "../board/icons";
import styles from "./agent.module.css";

/** Opens and closes the conversation. The dot marks a reply the user hasn't seen. */
export function AgentButton({
  open,
  unread,
  disabled,
  onToggle,
}: {
  open: boolean;
  unread: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      className={`${app.iconButton} ${styles.button}`}
      aria-label={unread ? "Bottleneck agent, new reply" : "Bottleneck agent"}
      aria-expanded={open}
      aria-keyshortcuts="Meta+B Control+B"
      title="Bottleneck agent (⌘B)"
      disabled={disabled}
      onClick={onToggle}
    >
      <BotIcon />
      {unread && <span className={styles.unread} />}
    </button>
  );
}
