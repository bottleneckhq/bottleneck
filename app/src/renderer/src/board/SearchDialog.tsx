import type { Epic, Project, Task } from "#schema";
import type { SearchAgent } from "../../../shared/agent-search";
import type { Reference } from "../../../shared/task-references";
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import styles from "../App.module.css";
import { SearchIcon } from "./icons";
import { Modal } from "./Modal";
import { StatusBadge } from "./StatusBadge";
import { providerLabels, remoteErrorMessage } from "./task-display";
import { highlightMatches, matchExcerpt, searchBoard, type TextPart } from "./task-search";

/** The highlight's ID when it's on the row that asks the agent. */
const askId = "ask";

/** What the agent found for a search. It's shown only while the search text stays the same. */
interface AgentSearch {
  query: string;
  status: "searching" | "done" | "failed";
  /** Best first. */
  ids: string[];
  error: string;
}

/** Searches tasks and epic titles within the selected project or group, or across all projects. */
export function SearchDialog({
  tasks,
  epics,
  projects,
  scope,
  showProjects,
  agent,
  onSelect,
  onSelectInTab,
  onClose,
}: {
  tasks: Task[];
  /** Omitted by the workspace's task picker. */
  epics?: Epic[];
  projects: Project[];
  /** The filtered project's or group's name. */
  scope?: string | undefined;
  /** Shows each result's project, for results that can span several. */
  showProjects: boolean;
  /** Offers to search by meaning with this agent. */
  agent: SearchAgent | null;
  onSelect: (reference: Reference) => void;
  /** Opens the result in a new navbar tab on Cmd/Ctrl+Return. Without it, Return's action runs. */
  onSelectInTab?: ((reference: Reference) => void) | undefined;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // The result's key keeps it highlighted when the board reloads.
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [agentSearch, setAgentSearch] = useState<AgentSearch | null>(null);
  const request = useRef(0);
  const text = query.trim();
  const found = agentSearch?.query === text ? agentSearch : null;
  const agentName = agent && providerLabels[agent.provider];
  const target = epics ? "tasks and epics" : "tasks";
  const wordMatches = useMemo(() => searchBoard(tasks, epics ?? [], query), [tasks, epics, query]);
  const picks = (found?.ids ?? []).flatMap((id) => tasks.find((task) => task.id === id) ?? []);
  const pickIds = new Set(picks.map(({ id }) => id));
  const matches = [
    ...picks.map((task) => ({ ...task, kind: "task" as const })),
    ...wordMatches.filter(({ kind, id }) => kind === "epic" || !pickIds.has(id)),
  ];
  const canAsk = Boolean(agent && text && tasks.length && (!found || found.status === "failed"));
  const optionIds = [...matches.map(({ kind, id }) => `${kind}:${id}`), ...(canAsk ? [askId] : [])];
  const highlighted = Math.max(0, optionIds.indexOf(highlightedId ?? ""));
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));
  useEffect(() => {
    list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [highlighted, query]);

  async function askAgent() {
    if (!agent) return;
    const current = ++request.current;
    const show = (result: Partial<AgentSearch>) => {
      if (current === request.current)
        setAgentSearch({ query: text, status: "done", ids: [], error: "", ...result });
    };
    show({ status: "searching" });
    // The agent's best match gets the highlight, unless the user moves it first.
    setHighlightedId(null);
    try {
      show({
        ids: await window.bottleneck.searchTasks({
          agent,
          query: text,
          taskIds: tasks.map((task) => task.id),
        }),
      });
    } catch (reason) {
      show({ status: "failed", error: remoteErrorMessage(reason) });
    }
  }

  function navigate(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = optionIds[(highlighted + step + optionIds.length) % optionIds.length];
      if (next) setHighlightedId(next);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const match = matches[highlighted];
      const inTab = event.metaKey || event.ctrlKey;
      if (match) ((inTab && onSelectInTab) || onSelect)({ kind: match.kind, id: match.id });
      else if (canAsk) void askAgent();
    }
  }

  return (
    <Modal
      title={`Search ${target}`}
      busy={false}
      onClose={onClose}
      className={styles.searchModal}
      initialFocusRef={input}
    >
      <label className={styles.search}>
        <SearchIcon />
        <input
          ref={input}
          role="combobox"
          aria-label={`Search ${target}`}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={optionIds.length > 0 ? `${listId}-${highlighted}` : undefined}
          placeholder={scope ? `Search ${target} in ${scope}…` : `Search ${target}…`}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlightedId(null);
          }}
          onKeyDown={navigate}
        />
      </label>
      <div
        id={listId}
        ref={list}
        className={`${styles.menuList} ${styles.searchResults}`}
        role="listbox"
        aria-label={`Matching ${target}`}
      >
        {matches.map((match, index) => (
          <button
            key={optionIds[index]}
            id={`${listId}-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={index === highlighted}
            data-highlighted={index === highlighted}
            className={styles.menuItem}
            // Keeps focus in the search field.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setHighlightedId(`${match.kind}:${match.id}`)}
            onClick={() => onSelect({ kind: match.kind, id: match.id })}
          >
            <span className={styles.searchText}>
              <span>
                <Highlighted parts={highlightMatches(match.title, query)} />
              </span>
              {match.kind === "task" && <Excerpt parts={matchExcerpt(match, query)} />}
            </span>
            <span className={styles.searchMeta}>
              {index < picks.length && <span className={styles.searchPick}>{agentName}</span>}
              {showProjects && (
                <span className={styles.searchProject}>
                  {projectNames.get(match.projectId) ?? "Project"}
                </span>
              )}
              {match.kind === "task" ? (
                <StatusBadge status={match.status} />
              ) : (
                <span className={styles.searchPick}>Epic</span>
              )}
            </span>
          </button>
        ))}
        {matches.length === 0 && (!found || found.status === "failed") && (
          <p className={styles.searchEmpty} role="presentation">
            {text ? (epics ? "No matching tasks or epics" : "No matching tasks") : "No tasks yet"}
          </p>
        )}
        {canAsk && (
          <button
            id={`${listId}-${matches.length}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={highlighted === matches.length}
            data-highlighted={highlighted === matches.length}
            className={`${styles.menuItem} ${styles.searchAsk}`}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setHighlightedId(askId)}
            onClick={() => void askAgent()}
          >
            <span>{found ? `Ask ${agentName} again` : `Ask ${agentName} to find “${text}”`}</span>
            <span className={styles.searchMeta}>Search by meaning</span>
          </button>
        )}
      </div>
      <p
        className={styles.searchStatus}
        role={found?.status === "failed" ? "alert" : "status"}
        data-failed={found?.status === "failed"}
      >
        {found?.status === "searching" && `${agentName} is looking for likely tasks…`}
        {found?.status === "failed" && found.error}
        {found?.status === "done" &&
          (picks.length === 0
            ? `${agentName} found no likely tasks.`
            : `${agentName} found ${picks.length} likely ${picks.length === 1 ? "task" : "tasks"}.`)}
      </p>
    </Modal>
  );
}

function Highlighted({ parts }: { parts: TextPart[] }) {
  return parts.map(({ text, match }, index) =>
    match ? <mark key={index}>{text}</mark> : <Fragment key={index}>{text}</Fragment>,
  );
}

function Excerpt({ parts }: { parts: TextPart[] | null }) {
  return (
    parts && (
      <small>
        <Highlighted parts={parts} />
      </small>
    )
  );
}
