import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  BOARD_COLUMN_IDS as ids,
  DEFAULT_WORKFLOW_ID,
  uuidv7,
  type Project,
  type Task,
  type TaskStatus,
} from "#schema";

import { standardLayout } from "../../../shared/board-layout";
import { moveButton, updateColumn } from "./board-draft";
import { TaskDetail } from "./TaskDetail";
import type { BoardState } from "./use-board";

const record = { createdAt: 1000, updatedAt: 1000, deletedAt: null, deviceId: uuidv7() };
const project: Project = { ...record, id: uuidv7(), name: "Bottleneck", defaultBranch: "main" };
const task: Task = {
  ...record,
  id: uuidv7(),
  projectId: project.id,
  title: "A title independent of the prompt",
  body: "Keep the prompt separate from the title.",
  status: "draft",
  needsInputReason: null,
  provider: "codex",
  model: "fixture-model",
  effortLevel: "high",
  tags: [],
};
const board: BoardState = {
  runs: [],
  inboxMenu: { current: null },
  systemNotifications: false,
  saveSystemNotifications: vi.fn(),
  projects: [project],
  projectGroups: [],
  tasks: [task],
  epics: [],
  runningTaskIds: new Set<string>(),
  cliTaskIds: new Set<string>(),
  activityPreviews: new Map(),
  waitingFor: new Map(),
  cardWorkspaces: new Map(),
  showWarmCacheIndicators: false,
  showTerminalIndicators: false,
  showMergeStatus: false,
  journalEnabled: false,
  linkPreferences: { web: "pane", file: "app" },
  conversationWidth: "standard",
  saveConversationWidth: vi.fn(async () => {}),
  collapsePreviousTurns: false,
  saveCollapsePreviousTurns: vi.fn(async () => {}),
  saveLinkPreferences: vi.fn(async () => {}),
  agentSearch: null,
  searchAgent: null,
  saveAgentSearch: vi.fn(),
  defaults: { provider: "codex", model: null, effortLevel: null },
  visibility: { disabledProviders: [], disabledModels: {} },
  lastModes: null,
  saveVisibility: vi.fn(async () => {}),
  loading: false,
  busy: false,
  error: null,
  refresh: vi.fn(async () => {}),
  setError: vi.fn(),
  createTask: vi.fn(async () => task),
  updateTask: vi.fn(async () => task),
  autosaveTask: vi.fn(async () => {}),
  respondTask: vi.fn(async () => task),
  mergeTask: vi.fn(),
  moveTask: vi.fn(async () => ({ task, workspace: null })),
  saveLayout: vi.fn(async () => {}),
  layout: standardLayout,
  workflows: [],
  assignments: { groups: {}, projects: {} },
  projectWorkflows: {},
  workflowOf: () => DEFAULT_WORKFLOW_ID,
  layoutFor: () => standardLayout,
  assignWorkflow: vi.fn(async () => {}),
  deleteWorkflow: vi.fn(async () => {}),
  previous: null,
  problem: null,
  archiveTask: vi.fn(async () => task),
  createEpic: vi.fn(),
  updateEpic: vi.fn(),
  setEpicBranch: vi.fn(),
  addEpicTask: vi.fn(async () => task),
  setTaskEpic: vi.fn(async () => task),
  createProject: vi.fn(async () => project),
  updateProject: vi.fn(async () => project),
  saveProjectGroups: vi.fn(async () => {}),
  saveWarmCacheIndicators: vi.fn(async () => {}),
  saveTerminalIndicators: vi.fn(async () => {}),
  saveMergeStatus: vi.fn(async () => {}),
  saveJournalEnabled: vi.fn(async () => {}),
  saveDefaults: vi.fn(async () => {}),
};

function render(
  status: TaskStatus,
  changes: Partial<Task> = {},
  defaults = board.defaults,
  layout = board.layout,
) {
  return renderToStaticMarkup(
    createElement(TaskDetail, {
      task: {
        ...task,
        status,
        needsInputReason: status === "needs_input" ? "auth" : null,
        ...changes,
      },
      project,
      board: { ...board, defaults, layoutFor: () => layout },
      onOpenFile: () => {},
      onClose: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenEpic: vi.fn(),
      onDirtyChange: vi.fn(),
    }),
  );
}

describe("task workspace", () => {
  it("shows an editable draft with the New task footer actions", () => {
    const html = render("draft");
    expect(html).toContain('aria-label="Task title"');
    expect(html).toContain('aria-label="Task prompt"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('value="A title independent of the prompt"');
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Save draft <kbd>⌘S<\/kbd><\/button>/);
    expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Queue <kbd>⌘⇧↵<\/kbd><\/button>/);
    expect(html).not.toContain("Done <kbd>");
    expect(html).toContain('aria-label="Task activity"');
    expect(html).not.toContain("<select");
    expect(html).not.toContain('aria-label="Reply to the agent"');
  });

  it("links to the task's epic beside its project", () => {
    const epic = { ...record, id: uuidv7(), projectId: project.id, title: "Launch plan", body: "" };
    board.epics.push(epic);
    const html = render("draft", { epicId: epic.id });
    board.epics.pop();
    expect(html).toContain('title="Open project"><span>Bottleneck</span>');
    expect(html).toContain('title="Open epic: Launch plan"><span>Launch plan</span>');
    expect(render("draft")).not.toContain("Open epic");
  });

  it("copies the task's reference from an icon", () => {
    const html = render("pending_approval");
    const number = /title="Copy Task (\d{6})"/.exec(html)?.[1];
    expect(html).toMatch(/<button[^>]*aria-label="Copy task reference"[^>]*><svg/);
    expect(html).not.toContain(`>Task ${number}<`);
    // Adding a tag is in the task actions menu.
    expect(html).not.toContain('aria-label="Add a tag"');
  });

  it("opens the board's columns from the task's status", () => {
    const html = render("draft");
    expect(html).toMatch(/<button[^>]*popoverTarget="[^"]+"[^>]*aria-label="Status: Draft\./i);
    const menu = /role="menu" aria-label="Move to".*?<\/div>/.exec(html)?.[0] ?? "";
    for (const { name } of standardLayout.columns) expect(menu).toContain(name);
    expect(menu.match(/aria-checked="true"/g)).toHaveLength(1);
    const placement = { columnId: ids.needsInput, status: "draft" as const };
    expect(render("draft", { placement })).toContain('aria-label="Status: Needs input. Move task"');
    expect(render("draft", { conversation: {} })).not.toContain('aria-label="Move to"');
  });

  it("disables Queue when the draft prompt is empty", () => {
    const html = render("draft", { body: "" });
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Queue <kbd>⌘⇧↵<\/kbd><\/button>/);
  });

  it.each(["queued", "working"] as const)("shows a feed and Stop for %s", (status) => {
    const html = render(status);
    expect(html).toContain('aria-label="Task activity"');
    expect(html).toContain("Latest prompt");
    expect(html).toMatch(/<button[^>]*aria-label="Stop task"/);
    expect(html).not.toContain('aria-label="Task prompt"');
    expect(html).not.toContain("Queue <kbd>");
    expect(html).not.toContain("Save draft <kbd>");
    expect(html).not.toContain("Done <kbd>");
    expect(html).toContain('aria-label="Reply to the agent"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toMatch(/<button[^>]*>Send <kbd>⌘↵<\/kbd><\/button>/);
    expect(html).not.toContain("Add follow-up");
  });

  it("shows a reply composer in review and a reply composer plus Retry when input is needed", () => {
    const review = render("pending_approval");
    expect(review).toContain("Done <kbd>");
    expect(review).toContain('aria-label="Reply to the agent"');
    expect(review).toMatch(/<button[^>]*>Send <kbd>⌘↵<\/kbd><\/button>/);
    const retry = render("needs_input");
    expect(retry).toContain('aria-label="Reply to the agent"');
    expect(retry).toMatch(
      /<button[^>]*title="Runs the agent [^>]*>Retry <kbd>⌘⇧↵<\/kbd><\/button>/,
    );
    expect(retry).toContain("Sign-in needed");
    expect(retry).not.toContain("Starts a new attempt with this prompt.");
    expect(retry).not.toContain("Steer");
  });

  it("shows the buttons chosen for the task's column instead of its own", () => {
    const layout = updateColumn(
      updateColumn(standardLayout, ids.review, {
        buttons: [
          { label: "Try again", action: "run", to: ids.queued },
          { label: "Ship", action: "finish", to: ids.done, main: true },
        ],
      }),
      ids.drafts,
      { buttons: [{ label: "Park", action: "none", to: ids.review }] },
    );
    const review = render("pending_approval", {}, board.defaults, layout);
    expect(review).toMatch(
      />Try again<\/button><button[^>]*_primary_[^>]*>Ship <kbd>⌘⇧↵<\/kbd><\/button>/,
    );
    expect(review).not.toContain("Done <kbd>");
    const draft = render("draft", {}, board.defaults, layout);
    expect(draft).toMatch(
      />Save draft <kbd>⌘S<\/kbd><\/button><button[^>]*>Park <kbd>⌘⇧↵<\/kbd><\/button>/,
    );
    expect(draft).not.toContain("Queue <kbd>");
  });

  it("renders reordered buttons in place and keeps the original main action", () => {
    const before = updateColumn(standardLayout, ids.review, {
      buttons: [
        { label: "Try again", action: "run", to: ids.queued },
        { label: "Ship", action: "finish", to: ids.done },
        { label: "Send to drafts", action: "stop", to: ids.drafts },
      ],
    });
    const column = before.columns.find(({ id }) => id === ids.review)!;
    const layout = updateColumn(before, ids.review, { buttons: moveButton(column, 0, 1) });

    expect(render("pending_approval", {}, board.defaults, layout)).toMatch(
      />Ship<\/button><button[^>]*_primary_[^>]*>Try again <kbd>⌘⇧↵<\/kbd><\/button><button[^>]*>Send to drafts<\/button>/,
    );
  });

  it("keeps the reply field visible on completed tasks so iteration can continue", () => {
    const html = render("done");
    expect(html).toContain('aria-label="Task activity"');
    expect(html).toContain('aria-label="Task actions"');
    expect(html).toContain('aria-label="Reply to the agent"');
    expect(html).toMatch(/<button[^>]*>Send <kbd>⌘↵<\/kbd><\/button>/);
    expect(html).not.toContain("Queue <kbd>");
    expect(html).not.toContain("Save draft <kbd>");
    expect(html).not.toContain("Stop task");
    expect(html).not.toContain("Done <kbd>");
  });

  it.each(["queued", "working", "needs_input", "pending_approval", "done"] as const)(
    "offers to rename the task from its title in %s",
    (status) => {
      expect(render(status)).toMatch(
        /<h2[^>]*><button[^>]*title="Click to rename"[^>]*>A title independent of the prompt<\/button><\/h2>/,
      );
    },
  );

  it("renders prompt content as text, including agent-supplied HTML", () => {
    const html = render("pending_approval", { body: '<img src=x onerror="alert(1)">' });
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img");
  });

  it.each(["working", "needs_input", "pending_approval", "done"] as const)(
    "shows the assigned CLI default in %s instead of today's app model",
    (status) => {
      const html = render(
        status,
        { model: null, effortLevel: null },
        { provider: "claude", model: "new-default", effortLevel: "xhigh" },
      );
      expect(html).toContain("CLI default");
      expect(html).not.toContain("new-default");
      expect(html).not.toContain("xhigh");
    },
  );
});
