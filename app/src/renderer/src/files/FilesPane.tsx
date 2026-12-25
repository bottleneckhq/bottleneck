import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";

import type { FileDocument, FileEntry, FileSelection, FilesScope } from "../../../shared/files";
import appStyles from "../App.module.css";
import { Markdown } from "../board/Markdown";
import { errorMessage } from "../board/task-display";
import styles from "./FilesPane.module.css";

export function fileSelectionKey(selection: FileSelection | undefined): string {
  if (!selection) return "";
  return selection.kind === "entry" ? `entry:${selection.path}` : `link:${selection.href}`;
}

export function FilesPane({
  taskId,
  projectId,
  projects,
  selection,
  onProject,
  onSelect,
  onDirtyChange,
}: {
  taskId: string | undefined;
  projectId?: string | undefined;
  projects: readonly { id: string; name: string }[];
  selection: FileSelection | undefined;
  onProject?: (id: string) => void;
  onSelect: (selection: FileSelection) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [tree, setTree] = useState(!selection);
  const [treeVersion, setTreeVersion] = useState(0);
  const scope = taskId ? { taskId } : projectId ? { projectId } : null;
  return (
    <section className={styles.pane} aria-label="Files">
      <div className={styles.bar}>
        {taskId ? (
          <strong>Files</strong>
        ) : (
          <select
            aria-label="Files project"
            data-pane-focus=""
            value={projectId ?? ""}
            onChange={(event) => onProject?.(event.target.value)}
          >
            <option value="">Choose a project</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        )}
        {scope && (
          <button
            type="button"
            data-pane-focus=""
            aria-expanded={tree}
            onClick={() => setTree(!tree)}
          >
            {tree ? "Hide folders" : "Browse files"}
          </button>
        )}
      </div>
      <div className={styles.body}>
        {scope && tree && (
          <nav
            className={styles.tree}
            aria-label="Workspace files"
            data-single={selection ? undefined : ""}
          >
            <button type="button" onClick={() => setTreeVersion((n) => n + 1)}>
              Refresh folders
            </button>
            <Folder
              key={`${taskId ?? projectId}:${treeVersion}`}
              scope={scope}
              directory=""
              selection={selection}
              onSelect={onSelect}
            />
          </nav>
        )}
        {scope && selection ? (
          <Document
            key={`${taskId ?? projectId}:${fileSelectionKey(selection)}`}
            scope={scope}
            selection={selection}
            onDirtyChange={onDirtyChange}
          />
        ) : scope && !tree ? (
          <p className={styles.message}>Browse files to open one.</p>
        ) : null}
      </div>
    </section>
  );
}

type FolderProps = {
  scope: FilesScope;
  directory: string;
  selection: FileSelection | undefined;
  onSelect: (selection: FileSelection) => void;
};

function Folder({ scope, directory, selection, onSelect }: FolderProps) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const taskId = "taskId" in scope ? scope.taskId : undefined;
  const projectId = "projectId" in scope ? scope.projectId : undefined;
  useEffect(() => {
    let current = true;
    void window.bottleneck
      .listFiles({ scope: taskId ? { taskId } : { projectId: projectId! }, directory })
      .then(
        (items) => {
          if (current) setEntries(items);
        },
        (reason: unknown) => {
          if (current) setError(errorMessage(reason));
        },
      );
    return () => {
      current = false;
    };
  }, [attempt, taskId, projectId, directory]);
  if (error)
    return (
      <div className={styles.message} role="alert">
        {error}{" "}
        <button
          type="button"
          onClick={() => {
            setError(undefined);
            setAttempt(attempt + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!entries)
    return (
      <p className={styles.message} role="status">
        Loading files…
      </p>
    );
  if (!entries.length) return <p className={styles.message}>Empty folder</p>;
  return (
    <ul className={styles.entries}>
      {entries.map(({ name, kind }) => {
        const path = directory ? `${directory}/${name}` : name;
        return (
          <li key={name}>
            {kind === "directory" ? (
              <Subfolder
                scope={scope}
                directory={path}
                name={name}
                selection={selection}
                onSelect={onSelect}
              />
            ) : (
              <button
                type="button"
                title={path}
                aria-current={
                  selection?.kind === "entry" && selection.path === path ? "true" : undefined
                }
                onClick={() => onSelect({ kind: "entry", path })}
              >
                {name}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Subfolder({ name, ...folder }: FolderProps & { name: string }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary title={folder.directory}>{name}</summary>
      {expanded && <Folder {...folder} />}
    </details>
  );
}

function Document({
  scope,
  selection,
  onDirtyChange,
}: {
  scope: FilesScope;
  selection: FileSelection;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [document, setDocument] = useState<FileDocument>();
  const [text, setText] = useState("");
  const [preview, setPreview] = useState(false);
  const [editing, setEditing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const dirty = !!document && text !== editorText(document.text);
  const notifyDirty = useEffectEvent(onDirtyChange);
  const read = useEffectEvent(() => window.bottleneck.readFileDocument({ scope, selection }));
  useEffect(() => {
    let current = true;
    void read().then(
      (file) => {
        if (!current) return;
        setDocument(file);
        setText(editorText(file.text));
        setPreview(file.markdown);
      },
      (reason: unknown) => {
        if (current) setError(errorMessage(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [attempt]);
  useEffect(() => {
    notifyDirty(dirty);
    return () => notifyDirty(false);
  }, [dirty]);
  useEffect(() => {
    if (editing && !preview) editor.current?.focus();
  }, [editing, preview]);

  function reload() {
    if (saving || (dirty && !window.confirm("Discard unsaved file changes and reload?"))) return;
    setDocument(undefined);
    setEditing(false);
    setError(undefined);
    setAttempt((n) => n + 1);
  }

  async function save() {
    if (!document?.editable || !dirty || saving) return;
    setSaving(true);
    setError(undefined);
    // Textareas use LF. Retain the file's line endings when they were consistent.
    const original = document.text;
    const next =
      original.includes("\r\n") && !original.replaceAll("\r\n", "").includes("\n")
        ? text.replaceAll("\n", "\r\n")
        : text;
    try {
      await window.bottleneck.saveFileDocument({
        scope,
        selection,
        path: document.path,
        previous: original,
        text: next,
      });
      setDocument({ ...document, text: next });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }

  function shortcut(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  }

  if (!document)
    return (
      <div className={styles.document}>
        {error ? (
          <div className={styles.message} role="alert">
            {error}{" "}
            <button type="button" onClick={reload}>
              Retry
            </button>
          </div>
        ) : (
          <p className={styles.message} role="status">
            Opening file…
          </p>
        )}
      </div>
    );
  return (
    <div className={styles.document} onKeyDown={shortcut}>
      <div className={styles.bar}>
        <strong title={document.path}>{document.name}</strong>
        {!document.editable && <span className={styles.status}>Read-only</span>}
        {dirty && <span className={styles.status}>Unsaved</span>}
        {document.markdown && (
          <button type="button" onClick={() => setPreview(!preview)}>
            {preview ? "Source" : "Preview"}
          </button>
        )}
        {document.editable &&
          (editing ? (
            <button type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPreview(false);
                setEditing(true);
              }}
            >
              Edit
            </button>
          ))}
        <button type="button" disabled={saving} onClick={reload}>
          Reload
        </button>
      </div>
      {error && (
        <div className={styles.message} role="alert">
          {error}
        </div>
      )}
      {preview ? (
        <article className={`${appStyles.markdown} ${styles.preview}`} tabIndex={0}>
          <Markdown text={text} />
        </article>
      ) : (
        <textarea
          ref={editor}
          className={styles.editor}
          aria-label={`Source for ${document.name}`}
          readOnly={!editing || saving}
          spellCheck={false}
          wrap="off"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      )}
    </div>
  );
}

function editorText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
