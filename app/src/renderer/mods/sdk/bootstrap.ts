import { createModClient } from "./index";

window.bottleneckMod = createModClient(window);
window.addEventListener("pagehide", () => window.bottleneckMod.dispose());
const report = (message: string) =>
  window.parent.postMessage({ type: "error", message: message.slice(0, 2000) }, "*");
window.addEventListener("error", (event) => report(event.message));
window.addEventListener("unhandledrejection", (event) =>
  report(event.reason instanceof Error ? event.reason.message : String(event.reason)),
);
window.addEventListener("bottleneck-mod-ready", () =>
  window.parent.postMessage({ type: "ready" }, "*"),
);
// A frame in a Workspace pane leaves ⌘[ and ⌘] to Workspace; on its own page a mod keeps them.
let embedded = false;
window.addEventListener("message", (event) => {
  if (event.source === window.parent && event.data?.type === "context")
    embedded = event.data.embedded === true;
});
// Mods focus their own controls when shown, which would take focus from another pane. In
// Workspace, hold that until this frame has focus. Responding to a click or key is fine:
// xterm cancels the browser's own focus on mousedown and focuses itself.
let lastFocus: HTMLElement | null = null;
const remember = (element: HTMLElement) => {
  lastFocus = element;
};
const focusElement = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (options) {
  const fromInput = window.event instanceof UIEvent && window.event.isTrusted;
  if (embedded && !fromInput && !document.hasFocus()) remember(this);
  else focusElement.call(this, options);
};
window.addEventListener("focusin", (event) => {
  if (event.target instanceof HTMLElement) remember(event.target);
});
window.addEventListener("focus", () => {
  window.parent.postMessage({ type: "focus" }, "*");
  // Chromium clears a frame's focused element when focus leaves it, so put it back.
  if (embedded && lastFocus?.isConnected && document.activeElement === document.body)
    focusElement.call(lastFocus, { preventScroll: true });
});
// Keyboard events do not cross frame boundaries, so shell shortcuts are posted to the shell.
// Held from before the mod loads, since a mod can replace `window.parent`.
const shell = window.parent;

function isEditable(event: KeyboardEvent): boolean {
  // Seen from the window, `target` is the host of a shadow root rather than the field in it.
  const target = event.composedPath()[0];
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** The shell shortcut a key press stands for, named as in the `shortcut` message. */
function shellShortcut(event: KeyboardEvent): string | undefined {
  if (event.isComposing || event.altKey) return undefined;
  const key = event.key.toLowerCase();
  if (event.metaKey || event.ctrlKey) {
    // Shift turns brackets into braces, so page and pane steps are read by physical key.
    const bracket = /^Bracket(Left|Right)$/.exec(event.code)?.[1];
    if (bracket && event.shiftKey) return bracket === "Left" ? "[" : "]";
    if (bracket && embedded) return bracket === "Left" ? "previousPane" : "nextPane";
    if (bracket) return undefined;
    // Page numbers are read by physical key, so layouts that shift digits still work.
    const digit = /^Digit([1-9])$/.exec(event.code)?.[1];
    if (digit && !event.shiftKey) return digit;
    if (key === "d" && embedded) return event.shiftKey ? "D" : "d";
    return !event.shiftKey && ["n", "p", "j", "k", "t", "u", ","].includes(key) ? key : undefined;
  }
  if (isEditable(event)) return undefined;
  if (key === "?") return key;
  if (["a", "m", "e"].includes(key)) return event.shiftKey ? key.toUpperCase() : key;
  return undefined;
}

function send(key: string, event: KeyboardEvent) {
  // Holding the key down must not split a pane or open a workspace or the journal for every repeat.
  if (event.repeat && ["d", "j", "t"].includes(key.toLowerCase())) return;
  shell.postMessage({ type: "shortcut", key, command: event.metaKey || event.ctrlKey }, "*");
}

// The shell's shortcuts are not the mod's to handle or block. This runs before the mod's code
// loads, so its capturing window listener is always first, and the mod never sees these keys.
window.addEventListener(
  "keydown",
  (event) => {
    // Ctrl is a terminal's own modifier, so those presses are offered to the mod first, below.
    if (event.ctrlKey && !event.metaKey) return;
    // The app menu closes panes, unless the page cancels the key first.
    if (event.metaKey && !event.altKey && event.key.toLowerCase() === "w") {
      event.stopImmediatePropagation();
      return;
    }
    const key = shellShortcut(event);
    if (!key) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    send(key, event);
  },
  true,
);

// Keys a mod may use itself: Escape, and shell shortcuts pressed with Ctrl.
window.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  const escape =
    embedded &&
    plain &&
    event.key === "Escape" &&
    !event.isComposing &&
    !event.repeat &&
    !document.querySelector("dialog[open], :popover-open");
  const key = escape ? "Escape" : shellShortcut(event);
  if (!key) return;
  if (!escape && key.toLowerCase() !== "d") {
    event.preventDefault();
    send(key, event);
    return;
  }
  // This listener runs before the mod's own, so wait to see whether the mod used the key.
  setTimeout(() => {
    if (!event.defaultPrevented) send(key, event);
  });
});
