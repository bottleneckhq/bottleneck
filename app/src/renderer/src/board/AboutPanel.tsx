import { useState } from "react";

import styles from "../App.module.css";
import icon from "../../../../resources/icon.png";

export function AboutPanel() {
  const [checked, setChecked] = useState(false);
  return (
    <div className={styles.about}>
      <img className={styles.aboutIcon} src={icon} alt="" />
      <h3>Bottleneck</h3>
      <p className={styles.aboutVersion}>Version {__APP_VERSION__}</p>
      <p>
        A local-first desktop app for orchestrating multiple AI coding agents. Bottleneck runs your
        local agent CLIs against your repositories in parallel and tracks their work on one board.
      </p>
      <a href="https://bottleneck.sh" target="_blank" rel="noreferrer">
        bottleneck.sh
      </a>
      <button type="button" onClick={() => setChecked(true)}>
        Check for updates
      </button>
      {checked && (
        <p className={styles.help} role="status">
          Automatic updates are coming soon. Visit bottleneck.sh for the latest version.
        </p>
      )}
    </div>
  );
}
