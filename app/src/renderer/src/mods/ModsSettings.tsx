import { useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";

import { sortModPages, type ModPage } from "../../../contract/mod/index";
import { copyableMod, parseModPackage } from "../../../contract/mod/package";
import styles from "../App.module.css";
import { errorMessage } from "../board/task-display";
import { Modal } from "../board/Modal";
import { GripIcon, OpenInNewIcon, TrashIcon } from "../board/icons";
import { ModEditor } from "./ModEditor";
import modStyles from "./ModsSettings.module.css";
import { exampleMod } from "./example";
import type { ModsState } from "./use-mods";

export function ModsSettings({
  mods,
  onOpenDocumentation,
}: {
  mods: ModsState;
  onOpenDocumentation?: (() => Promise<void>) | undefined;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ModPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<ModPage | null>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const savedIds = mods.pages.map((page) => page.manifest.id);
  const pages = preview ? sortModPages(mods.pages, preview) : mods.pages;

  function reorder(ids: string[]) {
    setError(null);
    if (ids.join("\n") === savedIds.join("\n")) return;
    void mods.reorder(ids).catch((reason) => setError(errorMessage(reason)));
  }

  /** Moves the dragged card past a neighbor once the pointer crosses that card's middle. */
  function dragOver(event: DragEvent<HTMLElement>, target: string) {
    if (!dragging || dragging === target) return;
    const ids = preview ?? savedIds;
    const from = ids.indexOf(dragging);
    const to = ids.indexOf(target);
    const box = event.currentTarget.getBoundingClientRect();
    const past = event.clientY > box.top + box.height / 2;
    if (from < to ? past : !past) setPreview(movedId(ids, dragging, to));
  }

  async function deleteMod(page: ModPage) {
    setError(null);
    setNotice(null);
    try {
      await mods.delete(page.manifest.id);
      setDeleting(null);
      setNotice(`${page.manifest.name} and its saved mod data deleted.`);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  async function copy(page: ModPage) {
    setError(null);
    setNotice(null);
    try {
      await navigator.clipboard.writeText(copyableMod(page));
      setNotice(`${page.manifest.name} copied. Paste it into Add mod in Bottleneck to install it.`);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  if (editing)
    return (
      <ModEditor
        page={editing}
        busy={mods.busy}
        onCancel={() => setEditing(null)}
        onSave={async (mod) => {
          await mods.save(mod, true);
          setEditing(null);
          setNotice(`${mod.manifest.name} saved and reloaded.`);
        }}
      />
    );

  if (adding)
    return (
      <ImportMod
        mods={mods}
        onClose={() => setAdding(false)}
        onInstalled={(name, hint) => {
          setAdding(false);
          setNotice(`${name} installed.${hint}`);
        }}
      />
    );

  return (
    <div className={styles.form}>
      <p className={styles.help}>
        Paste a shared mod to add a Workspace pane, and choose which mods new panes list. Edit
        personal mods and copy them to share your changes.
      </p>
      <div className={modStyles.settingsActions}>
        <button
          className={styles.primary}
          disabled={mods.loading || mods.busy}
          onClick={() => {
            setError(null);
            setNotice(null);
            setAdding(true);
          }}
        >
          Add mod
        </button>
        <button
          type="button"
          disabled={mods.busy || !onOpenDocumentation}
          onClick={() => {
            setError(null);
            void onOpenDocumentation?.().catch((reason) => setError(errorMessage(reason)));
          }}
        >
          Documentation <OpenInNewIcon />
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {mods.loading && <p role="status">Loading mods…</p>}
      <div
        className={modStyles.list}
        onDragOver={(event) => {
          if (!dragging) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }}
        onDrop={(event) => {
          if (!dragging) return;
          event.preventDefault();
          if (preview) reorder(preview);
        }}
      >
        {pages.map((page, index) => (
          <div
            className={`${modStyles.card} ${dragging === page.manifest.id ? modStyles.dragging : ""}`}
            key={page.manifest.id}
            draggable={!mods.busy}
            onDragStart={(event) => {
              event.dataTransfer.setData("application/x-bottleneck-mod", page.manifest.id);
              event.dataTransfer.effectAllowed = "move";
              setDragging(page.manifest.id);
            }}
            onDragOver={(event) => dragOver(event, page.manifest.id)}
            onDragEnd={() => {
              setDragging(null);
              setPreview(null);
            }}
          >
            <header className={modStyles.title}>
              <button
                type="button"
                className={`${styles.iconButton} ${modStyles.grip}`}
                aria-label={`Move ${page.manifest.name}`}
                title="Drag to reorder mods, or press the up and down arrow keys"
                disabled={mods.busy}
                onKeyDown={(event) => {
                  const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
                  if (!step) return;
                  event.preventDefault();
                  const to = index + step;
                  if (to >= 0 && to < savedIds.length)
                    reorder(movedId(savedIds, page.manifest.id, to));
                }}
              >
                <GripIcon />
              </button>
              <strong>{page.manifest.name}</strong>
              <span className={styles.help}>{page.bundled ? "Bundled" : "Personal"}</span>
              <label className={modStyles.newPanes}>
                Show in new panes
                <input
                  type="checkbox"
                  role="switch"
                  className={styles.switch}
                  aria-label={`Show ${page.manifest.name} in new panes`}
                  title={page.enabled ? undefined : `Enable ${page.manifest.name} first`}
                  checked={page.enabled && page.inNewPanes}
                  disabled={mods.busy || !page.enabled}
                  onChange={(event) => {
                    setError(null);
                    void mods
                      .setInNewPanes(page.manifest.id, event.target.checked)
                      .catch((reason) => setError(errorMessage(reason)));
                  }}
                />
              </label>
            </header>
            <p className={styles.help}>
              API operations: {page.manifest.operations.join(", ") || "None"}
            </p>
            {page.manifest.terminal && (
              <p className={styles.help}>Can run local commands and read terminal output.</p>
            )}
            {page.manifest.comments && (
              <p className={styles.help}>Can add code comments to your unsent task replies.</p>
            )}
            <div className={modStyles.actions}>
              <button
                disabled={mods.busy}
                onClick={() => {
                  setError(null);
                  void mods
                    .setEnabled(page.manifest.id, !page.enabled, Boolean(page.manifest.terminal))
                    .catch((reason) => setError(errorMessage(reason)));
                }}
              >
                {page.enabled ? "Disable" : "Enable"} {page.manifest.name}
              </button>
              {!page.bundled && (
                <button
                  disabled={mods.busy}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setEditing(page);
                  }}
                >
                  Edit {page.manifest.name}
                </button>
              )}
              <button disabled={mods.busy} onClick={() => void copy(page)}>
                Copy mod {page.manifest.name}
              </button>
              {!page.bundled && (
                <button
                  className={`${styles.iconButton} ${styles.dangerText}`}
                  aria-label={`Delete ${page.manifest.name}`}
                  title={`Delete ${page.manifest.name}`}
                  disabled={mods.busy}
                  onClick={() => {
                    setError(null);
                    setNotice(null);
                    setDeleting(page);
                  }}
                >
                  <TrashIcon />
                </button>
              )}
            </div>
            {page.bundled && (
              <p className={styles.help}>
                To install a personal copy, copy this mod and change its manifest ID before pasting.
              </p>
            )}
          </div>
        ))}
      </div>
      {mods.errors.map((message) => (
        <p key={message} className={styles.error} role="alert">
          {message}
        </p>
      ))}
      {error && !deleting && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div>
        <button disabled={mods.busy} onClick={() => void mods.refresh()}>
          Refresh mods
        </button>
      </div>
      {deleting && (
        <Modal
          title={`Delete ${deleting.manifest.name}?`}
          busy={mods.busy}
          onClose={() => setDeleting(null)}
          initialFocusRef={cancelDelete}
        >
          <div className={styles.form}>
            <p>
              Permanently delete {deleting.manifest.name}, its entire source folder, and all its
              saved mod data? This cannot be undone. Reinstalling requires a copy of the mod.
            </p>
            <p className={styles.help}>Your projects, tasks, and activity will stay.</p>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <footer className={styles.formFooter}>
              <button ref={cancelDelete} disabled={mods.busy} onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                className={styles.danger}
                disabled={mods.busy}
                onClick={() => void deleteMod(deleting)}
              >
                {mods.busy ? "Deleting…" : "Delete mod and data"}
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Returns `ids` with `id` moved to position `to`. */
export function movedId(ids: string[], id: string, to: number): string[] {
  const next = ids.filter((item) => item !== id);
  next.splice(to, 0, id);
  return next;
}

function ImportMod({
  mods,
  onClose,
  onInstalled,
}: {
  mods: ModsState;
  onClose: () => void;
  onInstalled: (name: string, hint: string) => void;
}) {
  const [text, setText] = useState("");
  const [replace, setReplace] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = useMemo(() => {
    try {
      return { mod: parseModPackage(text), error: null };
    } catch (reason) {
      return { mod: null, error: errorMessage(reason) };
    }
  }, [text]);
  const existing = mods.pages.find((page) => page.manifest.id === parsed.mod?.manifest.id);

  async function install(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      if (!parsed.mod) throw new Error(parsed.error ?? "Paste a mod first.");
      await mods.save(parsed.mod, replace);
      // A replaced mod keeps its choice. Shell access has to be enabled before it can be listed.
      onInstalled(
        parsed.mod.manifest.name,
        existing?.inNewPanes
          ? ""
          : parsed.mod.manifest.terminal
            ? " Enable it, then turn on Show in new panes to list it there."
            : " Turn on Show in new panes to list it there.",
      );
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  return (
    <form className={styles.form} onSubmit={(event) => void install(event)}>
      <h3>Add mod</h3>
      <p className={styles.help}>
        Paste a complete mod copied from Bottleneck or generated using its mod SDK.
      </p>
      <label>
        Mod JSON
        <textarea
          className={modStyles.code}
          rows={14}
          spellCheck={false}
          autoFocus
          disabled={mods.busy}
          value={text}
          placeholder={'{"manifest": {…}, "script": "…", "css": "…"}'}
          onChange={(event) => {
            setText(event.target.value);
            setReplace(false);
            setError(null);
          }}
        />
      </label>
      <div>
        <button
          type="button"
          disabled={mods.busy}
          onClick={() => {
            setText(copyableMod(exampleMod));
            setReplace(false);
            setError(null);
          }}
        >
          Use example mod
        </button>
      </div>
      {parsed.mod && (
        <div>
          <strong>{parsed.mod.manifest.name}</strong>
          <p className={styles.help}>
            API operations: {parsed.mod.manifest.operations.join(", ") || "None"}. Declared actions
            run through core with access to your real app data.
          </p>
          {parsed.mod.manifest.terminal && (
            <p className={styles.help}>Can run local commands and read terminal output.</p>
          )}
          {parsed.mod.manifest.comments && (
            <p className={styles.help}>Can add code comments to your unsent task replies.</p>
          )}
        </div>
      )}
      {existing?.bundled ? (
        <p className={styles.error} role="alert">
          This ID belongs to a bundled mod. Change the manifest ID to install a personal copy.
        </p>
      ) : (
        existing && (
          <label className={modStyles.replace}>
            <input
              type="checkbox"
              checked={replace}
              disabled={mods.busy}
              onChange={(event) => setReplace(event.target.checked)}
            />
            Replace {existing.manifest.name}. Its page reloads and unsent input is lost; saved
            preferences stay.
          </label>
        )
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <footer className={styles.formFooter}>
        <button type="button" disabled={mods.busy} onClick={onClose}>
          Cancel
        </button>
        <button
          className={styles.primary}
          disabled={mods.busy || !text.trim() || existing?.bundled || (!!existing && !replace)}
        >
          {mods.busy ? "Installing…" : replace ? "Replace mod" : "Install mod"}
        </button>
      </footer>
    </form>
  );
}
