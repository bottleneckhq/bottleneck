import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { ExecutionQuestion, ExecutionState, QuestionAnswers } from "#api";

import { api } from "../api";
import styles from "../App.module.css";
import {
  openCodeMode,
  isModeShortcut,
  modeSandboxed,
  nextPermissionMode,
} from "../../../shared/permission-modes";
import { useAgentVisibility, visibleModes } from "./agent-visibility";
import { errorMessage } from "./task-display";

export function useTaskExecution(id?: string, active = true) {
  const [reported, setState] = useState<ExecutionState | null>(null);
  const visibility = useAgentVisibility();
  const state = useMemo(
    () =>
      reported && {
        ...reported,
        modes: visibleModes(visibility, reported.provider, reported.modes, [
          reported.selectedMode,
          reported.effectiveMode,
          reported.pendingMode,
        ]),
      },
    [reported, visibility],
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const presses = useRef(0);
  const writing = useRef(new Set<string>());
  const revision = useRef(0);
  const actionError = useRef(false);
  useEffect(() => {
    setState(null);
    setError(null);
    setBusy(false);
    setNotice(null);
    presses.current = 0;
    actionError.current = false;
    revision.current++;
    return () => {
      revision.current++;
    };
  }, [id]);
  useEffect(() => {
    if (!id || !active) return;
    let alive = true;
    let reading = false;
    const refresh = async () => {
      if (reading || writing.current.has(id)) return;
      reading = true;
      const version = revision.current;
      try {
        const next = await api.call("tasks.execution", { id });
        if (alive && version === revision.current) {
          setState(next);
          if (!actionError.current) setError(null);
        }
      } catch (error) {
        if (alive && version === revision.current && !actionError.current)
          setError(errorMessage(error));
      } finally {
        reading = false;
      }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id, active]);
  const write = useCallback(
    async (call: (id: string) => Promise<ExecutionState>, mode?: string) => {
      if (!id || writing.current.has(id)) return false;
      writing.current.add(id);
      const version = ++revision.current;
      setBusy(true);
      setError(null);
      actionError.current = false;
      if (mode)
        setState((current) => (current?.runId ? { ...current, pendingMode: mode } : current));
      try {
        const next = await call(id);
        if (version === revision.current) setState(next);
        return true;
      } catch (error) {
        presses.current = 0;
        setNotice(null);
        if (version === revision.current) {
          actionError.current = true;
          setState((current) => (current ? { ...current, pendingMode: null } : current));
          setError(errorMessage(error));
        }
        return false;
      } finally {
        writing.current.delete(id);
        if (version === revision.current) setBusy(false);
      }
    },
    [id],
  );
  const change = useCallback(
    (operation: "mode" | "approval", value: string, decision?: "allow" | "deny", note?: string) =>
      write(
        (id) =>
          operation === "mode"
            ? api.call("tasks.setPermissionMode", { id, mode: value })
            : api.call("tasks.resolveApproval", {
                id,
                requestId: value,
                decision: decision ?? "deny",
                ...(note ? { note } : {}),
              }),
        operation === "mode" ? value : undefined,
      ),
    [write],
  );
  // One pending native question at a time is answered through the task's reply box.
  const question = state?.requests.find((request) => request.questions.length) ?? null;
  const [choices, setChoices] = useState<{
    requestId: string;
    values: QuestionAnswers;
  } | null>(null);
  const chosen: QuestionAnswers =
    question && choices?.requestId === question.id ? choices.values : {};
  /** Every question has a chosen option, so Send needs no typed text. */
  const chosenAll = Boolean(question?.questions.every((item) => chosen[item.id]?.length));
  function submit(values: QuestionAnswers, text = "") {
    if (!question) return Promise.resolve(false);
    const free = text.trim();
    const answers: QuestionAnswers = {};
    for (const item of question.questions) {
      const picked = values[item.id];
      if (picked?.length) answers[item.id] = picked;
      else if (free && item.allowsOther) answers[item.id] = [free];
      else {
        actionError.current = true;
        setError(
          `${item.allowsOther ? "Answer" : "Choose an option for"} “${item.header || item.question}” before sending.`,
        );
        return Promise.resolve(false);
      }
    }
    const requestId = question.id;
    return write((id) => api.call("tasks.answerQuestion", { id, requestId, answers }));
  }
  function choose(item: ExecutionQuestion, label: string) {
    if (!question || busy) return;
    const current = chosen[item.id] ?? [];
    const values = {
      ...chosen,
      [item.id]: item.multiSelect
        ? current.includes(label)
          ? current.filter((value) => value !== label)
          : [...current, label]
        : [label],
    };
    setChoices({ requestId: question.id, values });
    // Single-choice questions send on the click that answers the last of them.
    if (question.questions.every((value) => !value.multiSelect && values[value.id]?.length))
      void submit(values);
  }
  const answering = question && {
    request: question,
    chosen,
    chosenAll,
    /** Secret answers only go to a live agent, so those questions cannot wait for a later run. */
    pausable: !question.questions.some((item) => item.secret),
    choose,
    answer: (text: string) => submit(chosen, text),
    skip: () => change("approval", question.id, "deny"),
  };
  // Presses that arrive while loading, saving, or blocked apply once a change can start.
  useEffect(() => {
    if (!presses.current || !state || busy) return;
    const next = rotation(state);
    if (!next) return;
    presses.current--;
    if (!presses.current) setNotice(null);
    void change("mode", next);
  }, [state, busy, change]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      if (!presses.current) setNotice(null);
    }, 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  function rotate() {
    const next = state && !busy ? rotation(state) : null;
    if (next) {
      void change("mode", next);
      return;
    }
    if (!state || busy) {
      presses.current++;
      return;
    }
    const blocked = state.modes.find(
      (mode) =>
        !mode.available &&
        mode.unavailableReason &&
        (!state.runId ||
          !state.effectiveMode ||
          modeSandboxed(mode.id) === modeSandboxed(state.effectiveMode)),
    );
    if (blocked) presses.current++;
    setNotice(
      blocked
        ? `${blocked.unavailableReason} The mode changes once it can.`
        : "No other native mode is available.",
    );
  }
  function cycle(event: KeyboardEvent) {
    if (reserveModeShortcut(event)) rotate();
  }
  return { state, busy, error, notice, change, cycle, rotate, answering };
}
export type TaskExecutionControl = ReturnType<typeof useTaskExecution>;

/** The next mode Shift+Tab moves to, or null while only the current mode is available. */
function rotation(state: ExecutionState) {
  const current = state.effectiveMode ?? state.selectedMode;
  const modes =
    state.runId && current
      ? state.modes.filter((mode) => modeSandboxed(mode.id) === modeSandboxed(current))
      : state.modes;
  const next = nextPermissionMode(modes, current);
  return next === current ? null : next;
}

/**
 * Shift+Tab always cycles modes where offered; it never falls back to moving focus.
 * A held key is reserved too, but only the first press cycles.
 */
export function reserveModeShortcut(event: KeyboardEvent) {
  const shortcut = isModeShortcut({
    key: event.key,
    shiftKey: event.shiftKey,
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    repeat: false,
    isComposing: event.nativeEvent.isComposing,
    defaultPrevented: event.defaultPrevented,
  });
  if (!shortcut) return false;
  event.preventDefault();
  event.stopPropagation();
  return !event.repeat;
}

export type PermissionModePickerProps = Parameters<typeof PermissionModePicker>[0];
export type ModeControl = PermissionModePickerProps & { onKeyDown(event: KeyboardEvent): void };

/** A running task shows its acknowledged mode; otherwise the saved choice. */
export function executionModeControl(
  control: TaskExecutionControl,
  onKeyDown: (event: KeyboardEvent) => void = control.cycle,
): ModeControl | null {
  const { state } = control;
  return (
    state && {
      modes: state.modes,
      value: state.runId ? state.effectiveMode : state.selectedMode,
      pending: state.pendingMode,
      sandboxEnabled: state.sandboxEnabled,
      disabled: control.busy || Boolean(state.pendingMode),
      onChange: (mode) => void control.change("mode", mode),
      onKeyDown,
    }
  );
}
export function PermissionModePicker({
  modes,
  value,
  pending,
  disabled,
  onChange,
  onKeyDown,
  sandboxEnabled,
  placeholderLabel,
}: {
  modes: ExecutionState["modes"];
  value: string | null;
  pending?: string | null;
  disabled?: boolean;
  onChange(mode: string): void;
  onKeyDown?: (event: KeyboardEvent) => void;
  sandboxEnabled?: boolean | null;
  placeholderLabel?: string;
}) {
  if (!placeholderLabel && modes.some((mode) => mode.id === openCodeMode))
    placeholderLabel = "Choose mode";
  const current = modes.find((mode) => mode.id === value);
  const menu = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className={styles.permissionPicker}>
      <button
        type="button"
        ref={button}
        data-full-access={(value && !modeSandboxed(value)) || undefined}
        onKeyDown={onKeyDown}
        // Stays focusable while busy so repeated Shift+Tab presses keep their place.
        aria-disabled={disabled || undefined}
        disabled={!modes.length}
        onClick={() => {
          if (disabled || !menu.current || !button.current) return;
          if (menu.current.matches(":popover-open")) {
            menu.current.hidePopover();
            return;
          }
          menu.current.showPopover();
          const rect = button.current.getBoundingClientRect();
          menu.current.style.left = `${Math.max(8, Math.min(rect.right - menu.current.offsetWidth, window.innerWidth - menu.current.offsetWidth - 8))}px`;
          menu.current.style.top = `${Math.max(8, rect.top - menu.current.offsetHeight - 8)}px`;
        }}
        aria-label={`Permission mode: ${current?.label ?? value ?? placeholderLabel ?? "Loading"}`}
        aria-keyshortcuts="Shift+Tab"
        title="Change permission mode · Shift+Tab"
        aria-live="polite"
      >
        [{current?.label ?? value ?? placeholderLabel ?? "Loading…"}
        {pending ? ` → ${modes.find((mode) => mode.id === pending)?.label ?? pending}…` : ""} ▾]
      </button>
      <div ref={menu} popover="auto" className={styles.permissionMenu}>
        <small>
          {modes.some((mode) => mode.id === openCodeMode)
            ? "OpenCode runs without a sandbox"
            : value && !modeSandboxed(value)
              ? "Sandbox off"
              : sandboxEnabled
                ? "Sandbox enabled"
                : "Sandbox required except in Full Access"}{" "}
          · Shift+Tab cycles modes
        </small>
        {modes.length === 0 && <p>No supported native modes available.</p>}
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            disabled={disabled || !mode.available}
            aria-pressed={mode.id === value}
            title={mode.unavailableReason ?? mode.description}
            onClick={() => {
              onChange(mode.id);
              menu.current?.hidePopover();
              button.current?.focus();
            }}
          >
            <strong>
              {mode.label}
              {value && sandboxEnabled != null && modeSandboxed(value) !== modeSandboxed(mode.id)
                ? " and continue"
                : ""}
            </strong>
            <small>
              {mode.unavailableReason ??
                (value && sandboxEnabled != null && modeSandboxed(value) !== modeSandboxed(mode.id)
                  ? `Starts a new turn in this session. ${mode.description}`
                  : mode.description)}
            </small>
          </button>
        ))}
        {current && (
          <a href={current.documentationUrl} target="_blank" rel="noreferrer">
            Provider permission documentation ↗
          </a>
        )}
      </div>
    </div>
  );
}

export function TaskPermissionStatus({ control }: { control: TaskExecutionControl }) {
  return (
    <>
      {control.error && (
        <p role="alert" className={styles.error}>
          {control.error}
        </p>
      )}
      {control.notice && (
        <p role="status" className={styles.help}>
          {control.notice}
        </p>
      )}
      {control.state?.requests
        .filter((request) => !request.questions.length)
        .map((request) => (
          <ApprovalCard
            key={request.id}
            request={request}
            busy={control.busy}
            resolve={(decision, note) =>
              void control.change("approval", request.id, decision, note)
            }
          />
        ))}
    </>
  );
}
function ApprovalCard({
  request,
  busy,
  resolve,
}: {
  request: ExecutionState["requests"][number];
  busy: boolean;
  resolve(decision: "allow" | "deny", note: string): void;
}) {
  const [note, setNote] = useState("");
  return (
    <section
      className={styles.permissionRequest}
      aria-label="Pending permission request"
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
    >
      <strong>{request.title}</strong>
      <pre>{request.detail}</pre>
      {request.kind === "question" ? (
        <p>
          Bottleneck can’t show this question’s answer format. Skip it with a note, or stop the task
          and send a follow-up.
        </p>
      ) : (
        !request.canAllow && (
          <p>
            This request cannot be approved within the current sandbox or response format. Deny it
            with a note, or stop the task to adjust access.
          </p>
        )
      )}
      <input
        aria-label="Follow-up note to the agent"
        value={note}
        maxLength={2000}
        onChange={(event) => setNote(event.target.value)}
        placeholder="Optional follow-up note"
      />
      <div>
        <button
          type="button"
          disabled={busy || !request.canAllow}
          onClick={() => resolve("allow", note)}
        >
          Allow once
        </button>
        <button type="button" disabled={busy} onClick={() => resolve("deny", note)}>
          {request.kind === "question" ? "Skip" : "Deny"}
        </button>
      </div>
    </section>
  );
}

/** What to call a request in one line: its question, or a title when it has several or a long one. */
export function questionHeadline({ title, questions }: ExecutionState["requests"][number]) {
  const [only, ...others] = questions;
  return only?.question && others.length === 0 && only.question.length <= 160
    ? only.question
    : title;
}

/** A pending agent question with clickable choices, above the box that can answer it in words. */
export function TaskQuestion({
  control,
  headline = true,
}: {
  control: TaskExecutionControl;
  /** Off when `questionHeadline` is already shown above. */
  headline?: boolean;
}) {
  const answering = control.answering;
  if (!answering) return null;
  const { request, chosen } = answering;
  const shown = questionHeadline(request);
  const typed = request.questions.some((item) => item.allowsOther);
  return (
    <section className={styles.taskQuestion} aria-label="Agent question">
      {headline && <strong>{shown}</strong>}
      {request.questions.map((item) => (
        <fieldset key={item.id} aria-label={item.question || undefined} disabled={control.busy}>
          {item.header && <legend>{item.header}</legend>}
          {item.question && item.question !== shown && <p>{item.question}</p>}
          {item.options.length > 0 && (
            <div className={styles.questionOptions}>
              {item.options.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={chosen[item.id]?.includes(option.label) ?? false}
                  title={option.description || undefined}
                  onClick={() => answering.choose(item, option.label)}
                >
                  <span>{option.label}</span>
                  {option.description && <small>{option.description}</small>}
                </button>
              ))}
            </div>
          )}
          {item.multiSelect && <small>Choose any that apply, then send.</small>}
          {item.secret && (
            <small>This answer is sent to the agent but not saved to the timeline.</small>
          )}
        </fieldset>
      ))}
      {!typed && <small>Choose an option to answer.</small>}
    </section>
  );
}
