import { useEffect, useRef, useState, type ComponentProps } from "react";

import styles from "../App.module.css";
import type { JournalEdit } from "../../../shared/ipc";
import { remoteErrorMessage } from "./task-display";
import { focusFrame, ModHost } from "../mods/ModHost";

const refreshMs = 2000;

/** What Notes receives. The journal is null until it is read, with the reason if that fails. */
type JournalData = { journal: string | null; error?: string };

/**
 * Notes showing the journal file, over the page it was opened from. The shell reads and saves
 * the file, so the mod never gets access of its own. Agents and editors change the file too,
 * so the pane keeps reading it.
 */
export function JournalPane(
  props: Pick<ComponentProps<typeof ModHost>, "page" | "sdk" | "theme" | "onOpenTask">,
) {
  const root = useRef<HTMLElement>(null);
  const [data, setData] = useState<JournalData>({ journal: null });
  const saves = useRef(0);

  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      const started = saves.current;
      let next: JournalData;
      try {
        next = { journal: await window.bottleneck.readJournal() };
      } catch (reason) {
        next = { journal: null, error: remoteErrorMessage(reason) };
      }
      if (!current) return;
      // A read from before a save would put the old text back. A failed one keeps the last text.
      if (started === saves.current)
        setData((shown) => (next.journal === null && shown.journal !== null ? shown : next));
      timer = setTimeout(() => void refresh(), refreshMs);
    }
    void refresh();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, []);

  // Not a layout effect: the journal dialog closes with this opening, and first gives focus
  // back to the page below.
  useEffect(() => focusFrame(root.current?.querySelector("iframe") ?? null), []);

  async function save(edit: string) {
    saves.current++;
    const { saved, text } = await window.bottleneck
      .saveJournal(JSON.parse(edit) as JournalEdit)
      .catch((reason: unknown) => {
        throw new Error(remoteErrorMessage(reason));
      });
    setData({ journal: text });
    if (!saved) throw new Error("The journal changed outside this pane.");
  }

  return (
    <section ref={root} className={styles.journalPane} aria-label="Journal">
      {/* Embedded frames pass Escape to the shell, which closes the journal. */}
      <ModHost {...props} active embedded paneData={JSON.stringify(data)} onSavePane={save} />
    </section>
  );
}
