import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ExecutionState } from "#api";
import { expect, test, vi } from "vitest";
import { permissionModes } from "../../../shared/permission-modes";
import { TaskReply } from "./TaskReply";
import {
  PermissionModePicker,
  executionModeControl,
  questionHeadline,
  type TaskExecutionControl,
} from "./TaskPermissions";

test("the task footer shows the acknowledged mode while a different choice is pending", () => {
  const state: ExecutionState = {
    taskId: "task",
    provider: "claude",
    selectedMode: "manual",
    effectiveMode: "auto",
    pendingMode: "plan",
    runId: "run",
    sandboxEnabled: true,
    modes: permissionModes("claude"),
    requests: [],
  };
  const control: TaskExecutionControl = {
    state,
    busy: true,
    error: null,
    notice: null,
    change: vi.fn(),
    cycle: vi.fn(),
    rotate: vi.fn(),
    answering: null,
  };
  const html = renderToStaticMarkup(
    createElement(TaskReply, {
      value: "",
      onChange: vi.fn(),
      onSend: vi.fn(),
      disabled: false,
      status: "working",
      execution: control,
      mode: executionModeControl(control)!,
    }),
  );
  expect(html).toContain('aria-label="Permission mode: Auto"');
  expect(html).toContain("→ Plan mode…");
  expect(html).toContain("Sandbox enabled");
  expect(html).toContain('aria-keyshortcuts="Shift+Tab"');
});
test("the picker explains unavailable choices and opens outside pane clipping", () => {
  const modes = permissionModes("claude").map((mode) =>
    mode.id === "auto"
      ? { ...mode, available: false, unavailableReason: "Not available under this account policy." }
      : mode,
  );
  const html = renderToStaticMarkup(
    createElement(PermissionModePicker, { modes, value: "manual", onChange: vi.fn() }),
  );
  expect(html).toContain('popover="auto"');
  expect(html).toContain("Not available under this account policy.");
  expect(html).toContain("Provider permission documentation");
  expect(html).toContain("Sandbox required except in Full Access");
});

test("names a request by its question, unless there are several or it is long", () => {
  const item = {
    id: "scope",
    header: "Scope",
    question: "Which epics come first?",
    options: [],
    multiSelect: false,
    allowsOther: true,
    secret: false,
  };
  const request: ExecutionState["requests"][number] = {
    id: "request",
    runId: "run",
    kind: "question",
    title: "Claude has a question",
    detail: "",
    canAllow: false,
    questions: [item],
    createdAt: 1,
  };
  expect(questionHeadline(request)).toBe("Which epics come first?");
  expect(questionHeadline({ ...request, questions: [item, item] })).toBe("Claude has a question");
  expect(
    questionHeadline({ ...request, questions: [{ ...item, question: "Why? ".repeat(40) }] }),
  ).toBe("Claude has a question");
});
