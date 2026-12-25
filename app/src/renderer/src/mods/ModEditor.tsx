import { useState, type FormEvent } from "react";

import type { ModManifest, ModPage } from "../../../contract/mod/index";
import {
  copyableMod,
  modPackageSchema,
  parseModPackage,
  type ModPackage,
} from "../../../contract/mod/package";
import styles from "../App.module.css";
import { errorMessage } from "../board/task-display";
import modStyles from "./ModsSettings.module.css";

type Mode = "fields" | "raw";

export function ModEditor({
  page,
  busy,
  onSave,
  onCancel,
}: {
  page: ModPage;
  busy: boolean;
  onSave: (mod: ModPackage) => Promise<void>;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<Mode>("fields");
  // Raw edits can change manifest fields that have no input, such as version.
  const [manifest, setManifest] = useState<ModManifest>(page.manifest);
  const [name, setName] = useState(page.manifest.name);
  const [title, setTitle] = useState(page.manifest.page.title);
  const [script, setScript] = useState(page.script);
  const [css, setCss] = useState(page.css);
  const [operations, setOperations] = useState(page.manifest.operations.join(", "));
  const [raw, setRaw] = useState("");
  const [error, setError] = useState<string | null>(null);

  /** The mod described by the fields, unvalidated so raw mode can show and fix any mistake. */
  function fromFields() {
    return {
      manifest: {
        ...manifest,
        name,
        page: { title },
        stylesheet: css ? (manifest.stylesheet ?? "style.css") : manifest.stylesheet,
        operations: operations
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
      },
      script,
      css,
    };
  }

  /** Raw JSON must keep this mod's ID; installing under a new ID belongs in Add mod. */
  function fromRaw(): ModPackage {
    const mod = parseModPackage(raw);
    if (mod.manifest.id !== page.manifest.id)
      throw new Error(
        `Keep manifest ID ${page.manifest.id}. To install under a new ID, use Add mod.`,
      );
    return mod;
  }

  function switchMode(next: Mode) {
    if (next === mode) return;
    setError(null);
    if (next === "raw") {
      const mod = fromFields();
      const parsed = modPackageSchema.safeParse(mod);
      setRaw(parsed.success ? copyableMod(parsed.data) : JSON.stringify(mod, null, 2));
    } else {
      try {
        const mod = fromRaw();
        setManifest(mod.manifest);
        setName(mod.manifest.name);
        setTitle(mod.manifest.page.title);
        setScript(mod.script);
        setCss(mod.css);
        setOperations(mod.manifest.operations.join(", "));
      } catch (reason) {
        setError(errorMessage(reason));
        return;
      }
    }
    setMode(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await onSave(mode === "raw" ? fromRaw() : modPackageSchema.parse(fromFields()));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  return (
    <form className={styles.form} onSubmit={(event) => void submit(event)}>
      <h3>Edit {page.manifest.name}</h3>
      <p className={styles.help}>
        Save reloads this mod. Unsent input inside its page will be lost. Saved preferences stay.
      </p>
      <div className={modStyles.modeTabs} role="tablist" aria-label="Editor mode">
        {(
          [
            ["fields", "Fields"],
            ["raw", "Raw JSON"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            disabled={busy}
            aria-selected={mode === id}
            className={styles.tab}
            onClick={() => switchMode(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "raw" ? (
        <fieldset className={styles.fields} disabled={busy}>
          <p className={styles.help}>
            The complete mod, in the same format as Copy mod. Paste a full copied mod to replace
            everything at once.
          </p>
          <label>
            Mod JSON
            <textarea
              className={modStyles.code}
              rows={24}
              spellCheck={false}
              value={raw}
              onChange={(event) => setRaw(event.target.value)}
            />
          </label>
        </fieldset>
      ) : (
        <fieldset className={styles.fields} disabled={busy}>
          <label>
            Name
            <input
              value={name}
              maxLength={80}
              required
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Page title
            <input
              value={title}
              maxLength={80}
              required
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label>
            JavaScript
            <textarea
              className={modStyles.code}
              rows={16}
              spellCheck={false}
              value={script}
              onChange={(event) => setScript(event.target.value)}
            />
          </label>
          <label>
            CSS
            <textarea
              className={modStyles.code}
              rows={8}
              spellCheck={false}
              value={css}
              onChange={(event) => setCss(event.target.value)}
            />
          </label>
          <label>
            API operations (comma-separated)
            <textarea
              rows={2}
              spellCheck={false}
              value={operations}
              onChange={(event) => setOperations(event.target.value)}
            />
          </label>
        </fieldset>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <footer className={styles.formFooter}>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button className={styles.primary} disabled={busy}>
          {busy ? "Saving…" : "Save mod"}
        </button>
      </footer>
    </form>
  );
}
