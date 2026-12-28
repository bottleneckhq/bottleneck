import { ProviderMark } from "../board/icons";
import { formatCost, formatShare, formatTokens, type ModelUsage } from "./usage-data";
import styles from "./Usage.module.css";

/** Each model's cached share, tokens, and cost. */
export function ModelLines({ models }: { models: ModelUsage[] }) {
  return (
    <ul className={styles.modelLines}>
      {models.map((item) => (
        <li key={item.key}>
          <span className={styles.provider}>
            <ProviderMark provider={item.provider} />
            <span className={styles.cut}>{item.model}</span>
          </span>
          <span className={styles.dim}>
            {formatShare(item.cachedTokens, item.tokenCount)} cached
          </span>
          <span className={styles.dim}>{formatTokens(item.tokenCount)}</span>
          <span title={item.cost === null ? "No known price" : undefined}>
            {formatCost(item.cost)}
          </span>
        </li>
      ))}
    </ul>
  );
}
