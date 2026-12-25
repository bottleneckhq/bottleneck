import styles from "../App.module.css";
import { listedShortcuts } from "./shortcuts";

export function ShortcutsPanel({ journal }: { journal: boolean }) {
  return (
    <div className={styles.shortcuts}>
      {listedShortcuts(journal).map((section) => (
        <section key={section.title}>
          <h3>{section.title}</h3>
          <table>
            <tbody>
              {section.shortcuts.map((shortcut) => (
                <tr key={shortcut.keys.join(" ") + shortcut.description}>
                  <td>{shortcut.description}</td>
                  <td>
                    {shortcut.keys.map((key) => (
                      <kbd key={key}>{key}</kbd>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
      <p className={styles.help}>
        On Windows and Linux, use Ctrl in place of ⌘. Press ? again to close this list.
      </p>
    </div>
  );
}
