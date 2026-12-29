import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { modMessageSchema } from "../../../contract/mod/index";
import { forwardedShortcut } from "../../../shared/browser";
import { shortcutSections } from "../../src/board/shortcuts";

const postMessage = vi.fn();
const focusElement = vi.fn();
let hasFocus: boolean;
let focusListeners: (() => void)[];
let listeners: ((event: KeyboardEvent) => void)[];
let captureListeners: ((event: KeyboardEvent) => void)[];
let messageListeners: ((event: MessageEvent) => void)[];
const parent = { postMessage };

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  postMessage.mockClear();
  focusElement.mockClear();
  hasFocus = false;
  focusListeners = [];
  listeners = [];
  captureListeners = [];
  messageListeners = [];
  class FakeElement {
    isConnected = true;
  }
  Object.assign(FakeElement.prototype, { focus: focusElement });
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("UIEvent", class {});
  vi.stubGlobal("document", {
    querySelector: () => null,
    hasFocus: () => hasFocus,
    activeElement: null,
    body: null,
  });
  vi.stubGlobal("window", {
    parent,
    addEventListener: (type: string, listener: (event: never) => void, capture?: boolean) => {
      if (type === "keydown")
        (capture ? captureListeners : listeners).push(listener as (event: KeyboardEvent) => void);
      if (type === "focus") focusListeners.push(listener as () => void);
      if (type === "message") messageListeners.push(listener as (event: MessageEvent) => void);
    },
  });
  await import("./bootstrap");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function press(init: Partial<KeyboardEvent>) {
  const event = {
    key: "d",
    code: "KeyD",
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopImmediatePropagation() {
      this.stopped = true;
    },
    composedPath() {
      return [this.target];
    },
    ...init,
  };
  for (const listener of [...captureListeners, ...listeners])
    if (!event.stopped) listener(event as unknown as KeyboardEvent);
  vi.runAllTimers();
  return event;
}

const context = (embedded: boolean, source: unknown = parent) => {
  const data = { type: "context", visible: false, theme: { vars: {}, flags: {} }, embedded };
  for (const listener of messageListeners) listener({ source, data } as MessageEvent);
};

/** A mod that tries to take every key, as early as it can. */
function greedyMod() {
  const seen = vi.fn((event: KeyboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  });
  captureListeners.push(seen);
  listeners.push(seen);
  return seen;
}

// Escape goes to the mod first. Main handles Close and Rebuild.
const notForwarded = ["Esc", "⌘ W", "⌘ ⇧ B"];
const reserved = shortcutSections
  .filter(({ title }) => ["Global", "Workspace"].includes(title))
  .flatMap(({ shortcuts }) => shortcuts.map(({ keys }) => keys))
  .filter((keys) => !notForwarded.includes(keys.join(" ")))
  .flatMap((keys) => (keys.at(-1) === "2–8" ? [..."2345678"].map((digit) => ["⌘", digit]) : [keys]))
  .map((keys) => {
    const last = keys.at(-1)!;
    const shiftKey = keys.includes("⇧");
    const code =
      { "[": "BracketLeft", "]": "BracketRight", ",": "Comma" }[last] ??
      (/^\d$/.test(last) ? `Digit${last}` : `Key${last}`);
    const key = shiftKey ? ({ "[": "{", "]": "}" }[last] ?? last) : last.toLowerCase();
    return { label: keys.join(" "), key, code, metaKey: keys.includes("⌘"), shiftKey };
  });

test.each(reserved)(
  "a mod cannot see or block the listed shortcut $label",
  ({ key, code, metaKey, shiftKey }) => {
    context(true);
    const seen = greedyMod();
    const event = press({ key, code, metaKey, shiftKey });
    expect(seen).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    expect(postMessage).toHaveBeenCalledOnce();
    expect(modMessageSchema.safeParse(postMessage.mock.calls[0]![0]).success).toBe(true);
  },
);

test.each(reserved.filter(({ metaKey }) => metaKey))(
  "a Browser page passes the listed command shortcut $label to the shell",
  ({ key, code, shiftKey }) => {
    expect(forwardedShortcut({ key, code, shift: shiftKey })).toEqual({ key, code, shiftKey });
  },
);

test("a mod cannot redirect shortcuts by replacing window.parent", () => {
  Object.assign(window, { parent: { postMessage: vi.fn() } });
  press({ key: "k" });
  expect(postMessage).toHaveBeenCalledOnce();
});

test("Cmd+W skips the mod but stays available to the app menu", () => {
  const seen = greedyMod();
  expect(press({ key: "w" }).defaultPrevented).toBe(false);
  expect(seen).not.toHaveBeenCalled();
  expect(postMessage).not.toHaveBeenCalled();
});

test.each([
  [{ key: "d" }, "d"],
  [{ key: "D", shiftKey: true }, "D"],
])("forwards the split shortcut %o from a Workspace pane", (keys, key) => {
  press(keys);
  expect(postMessage).not.toHaveBeenCalled();
  context(true);
  press(keys);
  press({ ...keys, repeat: true });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "shortcut", key, command: true },
    "*",
  );
});

test("offers Ctrl to the mod first, so a terminal keeps its control keys", () => {
  context(true);
  const ctrl = { metaKey: false, ctrlKey: true };
  press({ key: "d", ...ctrl });
  press({ key: "k", ...ctrl });
  expect(postMessage.mock.calls.map(([message]) => message.key)).toEqual(["d", "k"]);
  postMessage.mockClear();
  greedyMod();
  press({ key: "d", ...ctrl });
  press({ key: "k", ...ctrl });
  expect(postMessage).not.toHaveBeenCalled();
});

test.each(["a", "m", "e", "A", "M", "E"])("forwards %s to cycle the agent defaults", (key) => {
  press({ key, metaKey: false, shiftKey: key !== key.toLowerCase() });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "shortcut", key, command: false },
    "*",
  );
});

test("leaves plain keys to text fields, including one inside a shadow root", () => {
  const field = Object.assign(new HTMLElement(), { tagName: "INPUT" });
  const seen = greedyMod();
  press({ key: "m", metaKey: false, target: field });
  press({ key: "A", metaKey: false, shiftKey: true, target: field });
  press({ key: "?", metaKey: false, target: new HTMLElement(), composedPath: () => [field] });
  expect(seen).toHaveBeenCalledTimes(3);
  expect(postMessage).not.toHaveBeenCalled();
});

test("leaves keys that are not shell shortcuts to the mod", () => {
  const seen = greedyMod();
  press({ key: "f" });
  press({ key: "m" });
  press({ key: "d", metaKey: false });
  press({ key: "m", metaKey: false, altKey: true });
  press({ key: "k", isComposing: true });
  expect(seen).toHaveBeenCalledTimes(5);
  expect(postMessage).not.toHaveBeenCalled();
});

test.each(["b", "j", "k", "t", "u"])("forwards Cmd/Ctrl+%s from a mod text field", (key) => {
  const target = Object.assign(new HTMLElement(), { tagName: "TEXTAREA" });
  for (const metaKey of [true, false]) {
    expect(press({ key, target, metaKey, ctrlKey: !metaKey }).defaultPrevented).toBe(true);
  }
  expect(postMessage.mock.calls).toEqual([
    [{ type: "shortcut", key, command: true }, "*"],
    [{ type: "shortcut", key, command: true }, "*"],
  ]);
  expect(modMessageSchema.safeParse(postMessage.mock.lastCall![0]).success).toBe(true);
});

test.each(["b", "j", "t"])("ignores repeats of Cmd/Ctrl+%s", (key) => {
  expect(press({ key, repeat: true }).defaultPrevented).toBe(true);
  expect(press({ key, repeat: true, metaKey: false, ctrlKey: true }).defaultPrevented).toBe(true);
  expect(postMessage).not.toHaveBeenCalled();
});

test.each([
  ["BracketLeft", "previousPane"],
  ["BracketRight", "nextPane"],
])("in a Workspace pane, %s steps panes before the mod sees it", (code, key) => {
  context(true);
  expect(press({ key: "", code }).defaultPrevented).toBe(true);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "shortcut", key, command: true },
    "*",
  );
  expect(modMessageSchema.safeParse(postMessage.mock.calls[0]![0]).success).toBe(true);
});

test("on its own page, a mod keeps the pane brackets and Shift still changes pages", () => {
  context(false);
  context(true, {});
  expect(press({ key: "]", code: "BracketRight" }).defaultPrevented).toBe(false);
  expect(postMessage).not.toHaveBeenCalled();
  press({ key: "}", code: "BracketRight", shiftKey: true });
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "shortcut", key: "]", command: true },
    "*",
  );
});

test("a mod in a pane waits for focus unless it answers the user's input", () => {
  const element = new HTMLElement();
  context(true);
  element.focus();
  expect(focusElement).not.toHaveBeenCalled();

  for (const listener of focusListeners) listener();
  expect(postMessage).toHaveBeenCalledExactlyOnceWith({ type: "focus" }, "*");
  expect(focusElement).toHaveBeenCalledOnce();
  // Focus already inside the frame stays where it is.
  Object.assign(document, { activeElement: element });
  for (const listener of focusListeners) listener();
  expect(focusElement).toHaveBeenCalledOnce();

  Object.assign(window, { event: Object.assign(new UIEvent("mousedown"), { isTrusted: true }) });
  element.focus();
  expect(focusElement).toHaveBeenCalledTimes(2);
});

test("a mod on its own page focuses its controls at once", () => {
  context(false);
  new HTMLElement().focus();
  expect(focusElement).toHaveBeenCalledOnce();
});

test("an embedded mod forwards Escape only when it leaves the key unhandled", () => {
  const escape = { key: "Escape", metaKey: false };
  context(false);
  press(escape);
  expect(postMessage).not.toHaveBeenCalled();
  context(true);
  press(escape);
  expect(postMessage).toHaveBeenCalledExactlyOnceWith(
    { type: "shortcut", key: "Escape", command: false },
    "*",
  );
  expect(modMessageSchema.safeParse(postMessage.mock.calls[0]![0]).success).toBe(true);
  postMessage.mockClear();
  listeners.push((event) => event.preventDefault());
  press(escape);
  expect(postMessage).not.toHaveBeenCalled();
});
