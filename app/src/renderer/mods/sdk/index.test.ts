import { afterEach, expect, test, vi } from "vitest";

import { modMessageSchema } from "../../../contract/mod/index";
import { createModClient } from "./index";

afterEach(() => vi.useRealTimers());
function setup() {
  const postMessage = vi.fn();
  const parent = { postMessage };
  let receive: (event: MessageEvent) => void;
  const setProperty = vi.fn();
  const setAttribute = vi.fn();
  const target = {
    parent,
    document: { documentElement: { style: { setProperty }, setAttribute } },
    addEventListener: (_name: string, listener: (event: MessageEvent) => void) => {
      receive = listener;
    },
    removeEventListener: vi.fn(),
  } as unknown as Window;
  const client = createModClient(target);
  const message = (data: unknown, source: unknown = parent) =>
    receive({ data, source } as MessageEvent);
  return { client, message, postMessage, parent, setProperty, setAttribute };
}

test("correlates replies and ignores messages from other windows", async () => {
  const { client, postMessage, message } = setup();
  const first = client.api.call("tasks.list", {});
  const second = client.openTask("some-task");
  expect(postMessage.mock.calls.map(([value]) => value.id)).toEqual([0, 1]);
  message({ type: "result", id: 0, result: { ok: true, data: { tasks: ["wrong sender"] } } }, {});
  message({ type: "result", id: 1, result: { ok: true, data: null } });
  message({ type: "result", id: 0, result: { ok: true, data: { tasks: [] } } });
  await expect(first).resolves.toEqual({ tasks: [] });
  await expect(second).resolves.toBeUndefined();
  client.dispose();
});

test("applies theme updates and reports current visibility to late subscribers", () => {
  const { client, message, setProperty, setAttribute } = setup();
  message({
    type: "context",
    visible: true,
    theme: { vars: { "--accent": "red" }, flags: { "data-badge": "bracket" } },
  });
  const listener = vi.fn();
  const unsubscribe = client.onVisibilityChange(listener);
  expect(listener).toHaveBeenCalledWith(true);
  expect(setProperty).toHaveBeenCalledWith("--accent", "red");
  expect(setAttribute).toHaveBeenCalledWith("data-badge", "bracket");
  message({ type: "context", visible: false, theme: { vars: {}, flags: {} } });
  expect(listener).toHaveBeenLastCalledWith(false);
  unsubscribe();
  client.dispose();
});

test("the task supplied by the host is available when a frame becomes visible", () => {
  const { client, message } = setup();
  const taskId = "01986d48-9f1f-702e-ad97-9dd80e951403";
  const visibleTask = vi.fn();
  client.onVisibilityChange((visible) => {
    if (visible) visibleTask(client.getTaskId());
  });
  const context = { type: "context", visible: true, taskId, theme: { vars: {}, flags: {} } };
  message(context, {});
  expect(client.getTaskId()).toBeNull();
  message(context);
  expect(visibleTask).toHaveBeenCalledWith(taskId);
  client.dispose();
});

test("opens an adjacent mod and delivers pane data only from the host", async () => {
  const { client, message, postMessage } = setup();
  const data = { kind: "example", ids: [1] };
  const pending = client.openPane("personal.example", data);
  expect(postMessage).toHaveBeenCalledWith(
    {
      type: "openPane",
      id: 0,
      request: { modId: "personal.example", data: JSON.stringify(data) },
    },
    "*",
  );
  message({ type: "result", id: 0, result: { ok: true, data: null } });
  await expect(pending).resolves.toBeUndefined();

  const listener = vi.fn();
  client.onPaneData(listener);
  const context = {
    type: "context",
    visible: true,
    theme: { vars: {}, flags: {} },
    paneData: JSON.stringify(data),
  };
  message(context, {});
  message(context);
  message(context);
  message({ ...context, paneData: undefined });
  expect(listener.mock.calls).toEqual([[null], [data], [null]]);
  client.dispose();
});

test("sends pane data to save and reports why the shell refused it", async () => {
  const { client, message, postMessage } = setup();
  const pending = client.savePaneData({ text: "Edited" });
  const sent = { type: "savePane", id: 0, data: '{"text":"Edited"}' };
  expect(postMessage).toHaveBeenCalledWith(sent, "*");
  expect(modMessageSchema.safeParse(sent).success).toBe(true);
  message({
    type: "result",
    id: 0,
    result: { ok: false, error: { code: "internal", message: "Nothing to save" } },
  });
  await expect(pending).rejects.toThrow("Nothing to save");
  client.dispose();
});

test("forwards API errors without fabricating data", async () => {
  const { client, message } = setup();
  const pending = client.storage.set("selection", { taskIds: [] });
  message({
    type: "result",
    id: 0,
    result: { ok: false, error: { code: "forbidden", message: "Disabled" } },
  });
  await expect(pending).rejects.toThrow("Disabled");
  client.dispose();
});

test("times out missing replies and rejects pending calls on unload", async () => {
  vi.useFakeTimers();
  const { client } = setup();
  const pending = client.api.call("tasks.list", {});
  const check = expect(pending).rejects.toThrow("did not respond");
  await vi.advanceTimersByTimeAsync(30_000);
  await check;
  const unloading = client.openTask("some-task");
  client.dispose();
  await expect(unloading).rejects.toThrow("unloaded");
  await expect(client.openTask("some-task")).rejects.toThrow("unloaded");
});

test("a merge waits for the user's answer without timing out", async () => {
  vi.useFakeTimers();
  const { client, message } = setup();
  const pending = client.api.call("tasks.merge", { id: "019b0000-0000-7000-8000-000000000001" });
  const check = expect(pending).rejects.toThrow("Declined");
  await vi.advanceTimersByTimeAsync(600_000);
  message({
    type: "result",
    id: 0,
    result: { ok: false, error: { code: "invalid_input", message: "Declined" } },
  });
  await check;
  client.dispose();
});

test("delivers shell commands from the host only", () => {
  const { client, message } = setup();
  const listener = vi.fn();
  const unsubscribe = client.onCommand(listener);
  message({ type: "command", command: "close" }, {});
  message({ type: "command", command: "quit" });
  message({ type: "command", command: "close" });
  expect(listener).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenCalledWith("close");
  unsubscribe();
  message({ type: "command", command: "close" });
  expect(listener).toHaveBeenCalledOnce();
  client.dispose();
});
