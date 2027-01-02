import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

import { terminalMod } from "../../mods/terminal/manifest";
import type { TaskDetail } from "../board/TaskDetail";
import type { BrowserPane } from "../browser/BrowserPane";
import { tabLayoutSetting, taskLayoutSetting, type Layout } from "./layout";
import { Workspace, type WorkspaceHandle } from "./Workspace";

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  browserPane: vi.fn<(props: ReactModule.ComponentProps<typeof BrowserPane>) => null>(() => null),
  useState: vi.fn((initial: unknown) => [initial, vi.fn()]),
  useEffect: vi.fn((effect: () => void | (() => void)) => effect()),
  useImperativeHandle: vi.fn<(ref: unknown, create: () => WorkspaceHandle) => void>(),
  taskDetail: vi.fn<(props: ReactModule.ComponentProps<typeof TaskDetail>) => null>(() => null),
}));
vi.mock("../board/TaskDetail", () => ({ TaskDetail: mocks.taskDetail }));
vi.mock("../api", () => ({ api: { call: mocks.call } }));
vi.mock("../browser/BrowserPane", () => ({ BrowserPane: mocks.browserPane }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: mocks.useState,
  useEffect: mocks.useEffect,
  useLayoutEffect: () => {},
  useImperativeHandle: mocks.useImperativeHandle,
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const taskId = "01986d48-9f1f-702e-ad97-9dd80e951403";
const startUrl = "https://example.test/start";
const finalUrl = "https://example.test/final";

test.each<{ key: string; initialTaskId?: string }>([
  { key: "ui.workspaceTabs.first" },
  { key: `ui.taskWorkspace.${taskId}`, initialTaskId: taskId },
])("saves the committed Browser URL and restores it from $key", async ({ key, initialTaskId }) => {
  const setting = { scope: "app", projectId: null, key } as const;
  const props = {
    setting,
    active: true,
    ...(initialTaskId && { initialTaskId }),
    board: { tasks: [], projects: [] } as unknown as ReactModule.ComponentProps<
      typeof Workspace
    >["board"],
    mods: { pages: [], paneEntries: [] } as unknown as ReactModule.ComponentProps<
      typeof Workspace
    >["mods"],
    theme: {} as ReactModule.ComponentProps<typeof Workspace>["theme"],
    onOpenTask: vi.fn(),
    onOpenProject: vi.fn(),
    onOpenEpic: vi.fn(),
    onCloseWorkspace: vi.fn(),
    ref: null,
  };
  vi.stubGlobal("window", {
    crypto: { randomUUID: () => "new-pane" },
    addEventListener: vi.fn(),
  });

  let saved: Layout = { paneId: "browser", content: { kind: "browser", url: startUrl } };
  if (initialTaskId) {
    saved = {
      split: "row",
      first: { paneId: "task", content: { kind: "task", id: initialTaskId } },
      second: saved,
    };
  }
  mocks.call.mockImplementation(async (operation: string, input: { value?: Layout }) => {
    if (operation === "settings.update") saved = input.value!;
    return { setting: { value: structuredClone(saved) } };
  });

  // Run the real settings effect, then render the layout it loaded.
  async function restore() {
    const setLayout = vi.fn<(layout: Layout) => void>();
    mocks.useState.mockReturnValueOnce([null, setLayout]);
    Workspace(props);
    await vi.waitFor(() => expect(setLayout).toHaveBeenCalledOnce());
    mocks.useState.mockReturnValueOnce([setLayout.mock.calls[0]![0], setLayout]);
    mocks.useEffect.mockImplementation(() => {});
    try {
      renderToStaticMarkup(Workspace(props));
    } finally {
      mocks.useEffect.mockImplementation((effect) => effect());
    }
    return mocks.browserPane.mock.lastCall![0];
  }

  const pane = await restore();
  expect(mocks.call).toHaveBeenCalledExactlyOnceWith("settings.get", setting);
  expect(pane.url).toBe(startUrl);

  pane.onNavigate(finalUrl);
  const browser = { paneId: "browser", content: { kind: "browser", url: finalUrl } };
  const updated = "split" in saved ? { ...saved, second: browser } : browser;
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenLastCalledWith("settings.update", { ...setting, value: updated }),
  );

  expect((await restore()).url).toBe(finalUrl);
  expect(mocks.call).toHaveBeenLastCalledWith("settings.get", setting);
});

test("saving a draft in a workspace tab keeps its pane", () => {
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  const setLayout = vi.fn();
  const layout: Layout = { paneId: "task", content: { kind: "task", id: taskId } };
  mocks.useState.mockReturnValueOnce([layout, setLayout]);
  mocks.useEffect.mockImplementation(() => {});
  type Props = ReactModule.ComponentProps<typeof Workspace>;
  const onCloseWorkspace = vi.fn();
  try {
    renderToStaticMarkup(
      Workspace({
        setting: tabLayoutSetting("first"),
        active: true,
        board: { tasks: [{ id: taskId }], projects: [], epics: [] } as unknown as Props["board"],
        mods: { pages: [], paneEntries: [] } as unknown as Props["mods"],
        theme: {} as Props["theme"],
        onOpenTask: vi.fn(),
        onOpenProject: vi.fn(),
        onOpenEpic: vi.fn(),
        onCloseWorkspace,
        ref: null,
      }),
    );
  } finally {
    mocks.useEffect.mockImplementation((effect) => effect());
  }

  mocks.taskDetail.mock.lastCall![0].onClose("saved");
  expect(setLayout).not.toHaveBeenCalled();
  expect(onCloseWorkspace).not.toHaveBeenCalled();
});

test.each([true, false])(
  "tracks enabled terminal panes in hidden task workspaces (%s)",
  (enabled) => {
    const onTerminalPaneChange = vi.fn();
    const layout: Layout = {
      paneId: "terminal",
      content: { kind: "mod", id: terminalMod.manifest.id },
    };
    const cleanup: (() => void)[] = [];
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    mocks.call.mockResolvedValue({ setting: null });
    mocks.useState.mockReturnValueOnce([layout, vi.fn()]);
    mocks.useEffect.mockImplementation((effect) => {
      const dispose = effect();
      if (dispose) cleanup.push(dispose);
    });
    type Props = ReactModule.ComponentProps<typeof Workspace>;
    try {
      Workspace({
        setting: taskLayoutSetting(taskId),
        active: false,
        initialTaskId: taskId,
        board: { tasks: [] } as unknown as Props["board"],
        mods: {
          pages: [{ enabled, manifest: terminalMod.manifest }],
          paneEntries: [],
        } as unknown as Props["mods"],
        theme: {} as Props["theme"],
        onOpenTask: vi.fn(),
        onOpenProject: vi.fn(),
        onOpenEpic: vi.fn(),
        onCloseWorkspace: vi.fn(),
        onTerminalPaneChange,
        ref: null,
      });
      expect(onTerminalPaneChange.mock.calls).toEqual(enabled ? [[taskId, true]] : []);
      cleanup.forEach((dispose) => dispose());
      expect(onTerminalPaneChange.mock.calls).toEqual(
        enabled
          ? [
              [taskId, true],
              [taskId, false],
            ]
          : [],
      );
    } finally {
      mocks.useEffect.mockImplementation((effect) => effect());
    }
  },
);

test("Cmd/Ctrl+W closes a pane, and the workspace with its last pane", async () => {
  vi.stubGlobal("window", {
    crypto: { randomUUID: () => "new-pane" },
    addEventListener: vi.fn(),
  });
  vi.stubGlobal("document", { activeElement: null });
  mocks.call.mockResolvedValue({ setting: null });
  const onCloseWorkspace = vi.fn();
  const pane = (paneId: string): Layout => ({ paneId, content: { kind: "task-list" } });
  type Props = ReactModule.ComponentProps<typeof Workspace>;
  function closeFocusedPane(layout: Layout) {
    mocks.useState.mockReturnValueOnce([layout, vi.fn()]);
    Workspace({
      setting: tabLayoutSetting("first"),
      active: true,
      board: { tasks: [] } as unknown as Props["board"],
      mods: { pages: [], paneEntries: [] } as unknown as Props["mods"],
      theme: {} as Props["theme"],
      onOpenTask: vi.fn(),
      onOpenProject: vi.fn(),
      onOpenEpic: vi.fn(),
      onCloseWorkspace,
      ref: null,
    });
    mocks.useImperativeHandle.mock.lastCall![1]().closeFocusedPane();
  }

  closeFocusedPane({ split: "row", first: pane("left"), second: pane("right") });
  expect(onCloseWorkspace).not.toHaveBeenCalled();
  await vi.waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith(
      "settings.update",
      expect.objectContaining({ value: pane("right") }),
    ),
  );
  closeFocusedPane(pane("only"));
  expect(onCloseWorkspace).toHaveBeenCalledOnce();
});
