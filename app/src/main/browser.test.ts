import { EventEmitter } from "node:events";

import { ipcMain, net, type BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";

import { modDocsUrl, type BrowserEvent, type BrowserRequest } from "../shared/browser.js";
import { BROWSER_CHANNEL, BROWSER_EVENT_CHANNEL } from "../shared/ipc.js";
import { registerBrowser } from "./browser.js";

class PageContents extends EventEmitter {
  url = "";
  destroyed = false;
  getURL = () => this.url;
  getTitle = () => "";
  isLoading = () => false;
  isDestroyed = () => this.destroyed;
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  loadURL = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined);
  reload = vi.fn();
  focused = false;
  isFocused = () => this.focused;
  focus = vi.fn();
  capturePage = vi.fn<() => Promise<typeof image>>().mockResolvedValue(image);
  close = vi.fn(() => {
    this.destroyed = true;
  });
  setWindowOpenHandler = vi.fn();
}

class PageView {
  webContents = new PageContents();
  visible = true;
  getVisible = () => this.visible;
  setVisible = vi.fn((visible: boolean) => {
    this.visible = visible;
  });
  setBounds = vi.fn();
  setBackgroundColor = vi.fn();
}

const handleProtocol = vi.hoisted(() =>
  vi.fn<(scheme: string, handler: (request: Request) => Promise<Response>) => void>(),
);

vi.mock("electron", () => ({
  net: { fetch: vi.fn() },
  ipcMain: { handle: vi.fn() },
  session: {
    fromPartition: () => ({
      setPermissionRequestHandler: vi.fn(),
      setPermissionCheckHandler: vi.fn(),
      protocol: { handle: handleProtocol },
    }),
  },
  WebContentsView: function () {
    return new PageView();
  },
}));

const id = "0b9ec7f0-3a4e-4d36-9e44-0e7a1f1d8f6b";
const appUrl = "file:///bottleneck/index.html";
const url = "https://example.test/start";
const bounds = { x: 10, y: 21, width: 300, height: 201 };
const snapshot = "data:image/png;base64,cGFnZQ==";
const image = {
  isEmpty: () => false,
  getSize: () => ({ width: 450, height: 302 }),
  toDataURL: () => snapshot,
};

async function openBrowser({
  background = false,
  windowFocused = true,
  onDevelopmentRebuild,
}: {
  background?: boolean;
  windowFocused?: boolean;
  onDevelopmentRebuild?: () => void;
} = {}) {
  const contentView = { addChildView: vi.fn<(view: PageView) => void>(), removeChildView: vi.fn() };
  const send = vi.fn<(channel: string, event: BrowserEvent) => void>();
  const window = Object.assign(new EventEmitter(), {
    contentView,
    isDestroyed: () => false,
    isFocused: () => windowFocused,
    webContents: Object.assign(new EventEmitter(), {
      id: 1,
      getZoomFactor: () => 1.5,
      send,
      focus: vi.fn(),
    }),
  });
  const handle = vi.mocked(ipcMain.handle);
  handle.mockClear();
  registerBrowser(
    window as unknown as BrowserWindow,
    (url) => url === appUrl,
    "0.1.0",
    background,
    onDevelopmentRebuild,
  );
  const [channel, handler] = handle.mock.calls[0]!;
  expect(channel).toBe(BROWSER_CHANNEL);
  const sender = {
    sender: window.webContents,
    senderFrame: { parent: null, url: appUrl },
  } as unknown as Parameters<typeof handler>[0];
  const request = (input: BrowserRequest) => handler(sender, input);
  await request({ action: "open", id, url });
  const view = contentView.addChildView.mock.calls[0]![0];
  return {
    contentView,
    request,
    send,
    view,
    contents: view.webContents,
    shell: window.webContents,
  };
}

function pauseCapture(contents: PageContents) {
  let finish!: () => void;
  contents.capturePage.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve(image);
    }),
  );
  return finish;
}

test("places the native view at scaled bounds and hides it with or without a snapshot", async () => {
  const { view, contents, request } = await openBrowser();
  expect(view.getVisible()).toBe(false);
  expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith(url);

  await request({ action: "show", id, bounds });
  expect(view.setBounds).toHaveBeenCalledExactlyOnceWith({
    x: 15,
    y: 32,
    width: 450,
    height: 302,
  });
  expect(view.getVisible()).toBe(true);
  await expect(request({ action: "hide", id, snapshot: true })).resolves.toBe(snapshot);
  expect(view.getVisible()).toBe(false);
  expect(contents.capturePage).toHaveBeenCalledOnce();

  await request({ action: "show", id, bounds });
  expect(view.getVisible()).toBe(true);
  await expect(request({ action: "hide", id, snapshot: false })).resolves.toBeNull();
  expect(view.getVisible()).toBe(false);
  expect(contents.capturePage).toHaveBeenCalledOnce();
});

test("allows a web redirect and reports the committed destination to the shell", async () => {
  const { contents, send } = await openBrowser();
  const destination = "https://example.test/final";
  const preventDefault = vi.fn();
  contents.emit("will-redirect", { url: destination, preventDefault });
  expect(preventDefault).not.toHaveBeenCalled();

  contents.url = destination;
  contents.emit("did-navigate");
  expect(send).toHaveBeenLastCalledWith(BROWSER_EVENT_CHANNEL, {
    id,
    type: "state",
    state: expect.objectContaining({ url: destination, error: null }),
  });
});

test("cancels redirects to unsupported URLs", async () => {
  const { contents } = await openBrowser();
  const preventDefault = vi.fn();
  contents.emit("will-redirect", { url: "file:///example.html", preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});

test("loads only the bundled document for the mod documentation address", async () => {
  const { contents, request, send } = await openBrowser();
  const address = `${modDocsUrl}#agentsusage`;
  await request({ action: "navigate", id, url: address });

  const loaded = contents.loadURL.mock.lastCall![0];
  const prefix = "data:text/html;charset=utf-8;base64,";
  expect(loaded).toMatch(/^data:text\/html/);
  expect(loaded).toContain("#agentsusage");
  const page = Buffer.from(loaded.slice(prefix.length).split("#")[0]!, "base64").toString();
  expect(page).toContain("Bottleneck 0.1.0");
  expect(page).toContain('id="operation-agents.usage"');
  expect(page).toContain('"usedPercent"');
  expect(page).toContain('id="creating-mods-for-users"');

  contents.url = loaded;
  contents.emit("did-navigate-in-page");
  expect(send).toHaveBeenLastCalledWith(BROWSER_EVENT_CHANNEL, {
    id,
    type: "state",
    state: expect.objectContaining({ url: address }),
  });

  const section = `${modDocsUrl}#operations`;
  const preventDefault = vi.fn();
  contents.emit("will-navigate", { url: section, preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(contents.loadURL).toHaveBeenLastCalledWith(loaded.replace("#agentsusage", "#operations"));

  await expect(request({ action: "navigate", id, url: "data:text/html,other" })).rejects.toThrow();
  expect(contents.loadURL).toHaveBeenCalledTimes(3);
});

test("opens local files, which only the address bar or another local file can reach", async () => {
  const { contents, request, send } = await openBrowser();
  const file = "file:///site/index.html";
  const follow = (target: string) => {
    const preventDefault = vi.fn();
    contents.emit("will-navigate", { url: target, preventDefault });
    return preventDefault;
  };
  contents.url = url;
  expect(follow(file)).toHaveBeenCalledOnce();

  await request({ action: "navigate", id, url: file });
  expect(contents.loadURL).toHaveBeenLastCalledWith(file);
  await expect(
    request({ action: "navigate", id, url: "file://server/share/index.html" }),
  ).rejects.toThrow();

  contents.url = file;
  expect(follow("file:///site/about.html")).not.toHaveBeenCalled();
  expect(follow("file://server/share/index.html")).toHaveBeenCalledOnce();

  contents.emit("did-fail-load", {}, -2, "ERR_FAILED", file, true);
  expect(send).toHaveBeenLastCalledWith(BROWSER_EVENT_CHANNEL, {
    id,
    type: "state",
    state: expect.objectContaining({ error: "The file doesn't exist or can't be read." }),
  });
});

test("serves local files with a policy that keeps them from reading other files", async () => {
  await openBrowser();
  const [scheme, serve] = handleProtocol.mock.lastCall!;
  expect(scheme).toBe("file");
  vi.mocked(net.fetch).mockResolvedValueOnce(
    new Response("<h1>Site</h1>", { headers: { "Content-Type": "text/html" } }),
  );
  const response = await serve(new Request("file:///site/index.html"));
  expect(await response.text()).toBe("<h1>Site</h1>");
  expect(response.headers.get("Content-Type")).toBe("text/html");
  const policy = response.headers.get("Content-Security-Policy")!;
  for (const directive of ["connect-src", "frame-src", "object-src", "worker-src"])
    expect(policy).toContain(directive);
  expect(policy).not.toMatch(/file:|\*|'self'/);

  vi.mocked(net.fetch).mockRejectedValueOnce(new Error("net::ERR_FILE_NOT_FOUND"));
  expect((await serve(new Request("file:///site/missing.html"))).type).toBe("error");
});

test("reports a main-frame load failure and clears it on retry", async () => {
  const { contents, request, send } = await openBrowser();
  contents.emit("did-fail-load", {}, -3, "net::ERR_ABORTED", url, true);
  contents.emit("did-fail-load", {}, -102, "net::ERR_CONNECTION_REFUSED", url, false);
  expect(send).not.toHaveBeenCalled();

  contents.emit("did-fail-load", {}, -102, "net::ERR_CONNECTION_REFUSED", url, true);
  expect(send).toHaveBeenLastCalledWith(BROWSER_EVENT_CHANNEL, {
    id,
    type: "state",
    state: expect.objectContaining({ error: "ERR_CONNECTION_REFUSED" }),
  });
  await expect(request({ action: "reload", id })).resolves.toMatchObject({ error: null });
  expect(contents.reload).toHaveBeenCalledOnce();
});

test("closing during capture detaches the view and leaves it untouched when capture settles", async () => {
  const { view, contents, contentView, request } = await openBrowser();
  const finishCapture = pauseCapture(contents);
  await request({ action: "show", id, bounds });
  const hidden = request({ action: "hide", id, snapshot: true });
  expect(contents.capturePage).toHaveBeenCalledOnce();

  await request({ action: "close", id });
  expect(contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(view);
  expect(contents.close).toHaveBeenCalledOnce();
  view.setVisible.mockClear();
  finishCapture();
  await hidden;
  expect(view.setVisible).not.toHaveBeenCalled();
  await expect(request({ action: "show", id, bounds })).rejects.toThrow("This page is closed.");
});

test("a late snapshot does not hide a view that has been shown again", async () => {
  const { view, contents, request } = await openBrowser();
  const finishCapture = pauseCapture(contents);
  await request({ action: "show", id, bounds });
  const hidden = request({ action: "hide", id, snapshot: true });

  await request({ action: "show", id, bounds });
  finishCapture();
  await hidden;
  expect(view.getVisible()).toBe(true);
});

test("takes the keyboard back from a focused page only when it leaves the screen", async () => {
  const { view, contents, request, shell } = await openBrowser();
  contents.focused = true;
  await request({ action: "show", id, bounds });
  await request({ action: "hide", id, snapshot: true });
  expect(shell.focus).not.toHaveBeenCalled();

  await request({ action: "show", id, bounds });
  await request({ action: "hide", id, snapshot: false });
  expect(shell.focus).toHaveBeenCalledOnce();
  expect(view.getVisible()).toBe(false);
});

function pressCommand(
  contents: PageContents,
  key: string,
  code: string,
  { isAutoRepeat = false, shift = false } = {},
) {
  const preventDefault = vi.fn();
  const command = process.platform === "darwin" ? { meta: true } : { control: true };
  const input = { type: "keyDown", key, code, shift, alt: false, isAutoRepeat, ...command };
  contents.emit("before-input-event", { preventDefault }, input);
  return preventDefault;
}

test.each([
  ["[", "BracketLeft", false],
  ["b", "KeyB", false],
  ["}", "BracketRight", true],
])("gives the shell the keyboard before passing on Cmd/Ctrl+%s", async (key, code, shift) => {
  const { contents, send, shell } = await openBrowser();
  expect(pressCommand(contents, key, code, { shift })).toHaveBeenCalledOnce();
  expect(shell.focus).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledExactlyOnceWith(BROWSER_EVENT_CHANNEL, {
    id,
    type: "shortcut",
    shortcut: { key, code, shiftKey: shift },
  });
  expect(shell.focus.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder[0]!);
});

test("keeps the keyboard in the page for its own keys and ignored repeats", async () => {
  const { contents, send, shell } = await openBrowser();
  expect(pressCommand(contents, "c", "KeyC")).not.toHaveBeenCalled();
  for (const key of ["b", "d", "j", "t"])
    expect(
      pressCommand(contents, key, `Key${key.toUpperCase()}`, { isAutoRepeat: true }),
    ).toHaveBeenCalledOnce();
  expect(shell.focus).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("rebuilds from the page only in development, without forwarding to the shell", async () => {
  const onDevelopmentRebuild = vi.fn();
  const { contents, send, shell } = await openBrowser({ onDevelopmentRebuild });
  expect(pressCommand(contents, "B", "KeyB", { shift: true })).toHaveBeenCalledOnce();
  expect(
    pressCommand(contents, "B", "KeyB", { shift: true, isAutoRepeat: true }),
  ).not.toHaveBeenCalled();
  expect(onDevelopmentRebuild).toHaveBeenCalledOnce();
  expect(shell.focus).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();

  const packaged = await openBrowser();
  expect(pressCommand(packaged.contents, "B", "KeyB", { shift: true })).not.toHaveBeenCalled();
  expect(packaged.send).not.toHaveBeenCalled();
});

test.each([
  [false, false, 1],
  [true, false, 0],
  [true, true, 1],
])(
  "with a background launch %s and a focused window %s, focuses a page %i times",
  async (background, windowFocused, times) => {
    const { contents, request } = await openBrowser({ background, windowFocused });
    await request({ action: "focus", id });
    expect(contents.focus).toHaveBeenCalledTimes(times);
  },
);

test("returns the keyboard to the shell only when a focused page closes", async () => {
  const unfocused = await openBrowser();
  await unfocused.request({ action: "close", id });
  expect(unfocused.shell.focus).not.toHaveBeenCalled();

  const focused = await openBrowser();
  focused.contents.focused = true;
  await focused.request({ action: "close", id });
  expect(focused.shell.focus).toHaveBeenCalledOnce();
  expect(focused.contents.close).toHaveBeenCalledOnce();
});
