import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import {
  browserUrl,
  isModDocsUrl,
  type BrowserRequest,
  type BrowserShortcut,
  type BrowserState,
} from "../../../shared/browser";
import { RefreshIcon } from "../board/icons";
import { isPlain } from "../board/shortcuts";
import { errorMessage } from "../board/task-display";
import { ToastDismiss } from "../toasts/use-toasts";
import styles from "./Browser.module.css";

function overlappingElements(element: HTMLElement, selector: string): HTMLElement[] {
  const page = element.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>(selector)].filter((overlay) => {
    const rect = overlay.getBoundingClientRect();
    return (
      rect.left < page.right &&
      rect.right > page.left &&
      rect.top < page.bottom &&
      rect.bottom > page.top
    );
  });
}

/** True when shell UI would be drawn behind the page, which sits above the shell. */
export function isOverlapped(element: HTMLElement | null): boolean {
  if (!element) return false;
  return (
    Boolean(document.querySelector("dialog:modal")) ||
    overlappingElements(element, ":popover-open, [data-browser-overlay], [data-toast-card]")
      .length > 0
  );
}

function useOverlapped(element: RefObject<HTMLElement | null>, watching: boolean): boolean {
  const [overlapped, setOverlapped] = useState(false);
  useEffect(() => {
    if (!watching) {
      setOverlapped(false);
      return;
    }
    let frame = 0;
    const check = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      setOverlapped(isOverlapped(element.current));
    };
    // The shell changes often, so check once per frame.
    const schedule = () => {
      frame ||= requestAnimationFrame(check);
    };
    const toastSettled = (event: AnimationEvent) => {
      if (event.target instanceof Element && event.target.hasAttribute("data-toast-card"))
        schedule();
    };
    check();
    // Popovers and dialogs report opening and closing; check those at once.
    document.addEventListener("toggle", check, true);
    // Toasts slide in, and resizing can move the cards or the page without a DOM mutation.
    document.addEventListener("animationend", toastSettled);
    window.addEventListener("resize", schedule);
    const pageSize = new ResizeObserver(schedule);
    if (element.current) pageSize.observe(element.current);
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("toggle", check, true);
      document.removeEventListener("animationend", toastSettled);
      window.removeEventListener("resize", schedule);
      pageSize.disconnect();
      observer.disconnect();
    };
  }, [watching]);
  return overlapped;
}

/**
 * Pass a shell shortcut pressed in the page on to the shell's keyboard handler. Returns
 * whether the shell used it.
 */
function dispatchShortcut({ key, code, shiftKey }: BrowserShortcut): boolean {
  return !window.dispatchEvent(
    new KeyboardEvent("keydown", { key, code, shiftKey, ctrlKey: true, cancelable: true }),
  );
}

/**
 * A web page in a Workspace pane. Main draws the page in a native view over the page area,
 * so this component keeps that view's bounds in step and hides it, leaving a snapshot,
 * while a shell menu, dialog, toast card, or pane drag would otherwise be drawn behind it.
 */
export function BrowserPane({
  url,
  active,
  covered,
  onNavigate,
  onFocus,
}: {
  /** The page to open first. Later changes are ignored; the pane reports its own. */
  url: string | undefined;
  active: boolean;
  /** Something the page can't detect covers the pane, such as a pane drag. */
  covered: boolean;
  onNavigate: (url: string) => void;
  onFocus: () => void;
}) {
  const [id] = useState(() => window.crypto.randomUUID());
  const [initialUrl] = useState(() => (url ? browserUrl(url) : null));
  const [state, setState] = useState<BrowserState | null>(null);
  // Focus can stay in the address bar through a redirect. Only unsent edits override the page.
  const [edit, setEdit] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const dismissToast = useContext(ToastDismiss);
  const page = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const latest = useRef({ onNavigate, onFocus });
  latest.current = { onNavigate, onFocus };
  const hasPage = Boolean(state?.url) && !state?.error;
  const overlapped = useOverlapped(page, active && hasPage);
  const shown = active && hasPage && !covered && !overlapped;
  const showing = useRef({ shown, placed: "" });
  const restoring = useRef(Boolean(initialUrl));
  // The journal note was opened from the page, which gets the keyboard back afterwards.
  const returning = useRef(false);
  const hasKeyboard = useRef(false);
  showing.current.shown = shown;

  function call(request: BrowserRequest) {
    return window.bottleneck.browser(request).catch((reason: unknown) => {
      setProblem(errorMessage(reason));
      return null;
    });
  }

  /** A page under a toast or menu would be hidden with the keyboard, so the shell keeps it. */
  function focusPage() {
    if (!isOverlapped(page.current)) void call({ action: "focus", id });
  }

  useEffect(() => {
    const elsewhere = () => {
      hasKeyboard.current = false;
    };
    document.addEventListener("focusin", elsewhere);
    return () => document.removeEventListener("focusin", elsewhere);
  }, []);

  useEffect(() => {
    let current = true;
    const unsubscribe = window.bottleneck.onBrowserEvent((event) => {
      if (event.id !== id) return;
      if (event.type === "state") {
        setState(event.state);
        return;
      }
      if (event.type === "focus") {
        // The shell keeps its focused element while the page has the keyboard. Left alone, it
        // would get focus again with the shell, and could send focus back here or misreport
        // the current pane.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        hasKeyboard.current = true;
        latest.current.onFocus();
        return;
      }
      // Anything else focusing in the shell, or a shortcut, moves the keyboard from the page.
      hasKeyboard.current = false;
      if (event.shortcut.key.toLowerCase() === "l" && !event.shortcut.shiftKey) {
        address.current?.focus();
        address.current?.select();
      } else {
        const handled = dispatchShortcut(event.shortcut);
        // With the journal off, no note opens.
        returning.current = handled && event.shortcut.key.toLowerCase() === "j";
      }
    });
    void call({ action: "open", id, ...(initialUrl && { url: initialUrl }) }).then((opened) => {
      if (current && opened) setState(opened as BrowserState);
    });
    return () => {
      current = false;
      unsubscribe();
      void window.bottleneck.browser({ action: "close", id }).catch(console.error);
    };
  }, [id]);

  const pageUrl = state?.url ?? "";
  const draft = edit ?? (pageUrl || initialUrl || "");
  useEffect(() => {
    if (pageUrl) latest.current.onNavigate(pageUrl);
  }, [pageUrl]);

  function place() {
    const element = page.current;
    if (!element || !showing.current.shown) return;
    const { x, y, width, height } = element.getBoundingClientRect();
    const placed = `${x},${y},${width},${height}`;
    if (placed === showing.current.placed) return;
    showing.current.placed = placed;
    void window.bottleneck
      .browser({ action: "show", id, bounds: { x, y, width, height } })
      .catch(console.error);
  }

  // Pane moves and resizes re-render this component, so measure after every render.
  useLayoutEffect(place);

  useEffect(() => {
    const element = page.current;
    if (!element) return;
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);

  useEffect(() => {
    if (shown) {
      setSnapshot(null);
      // Workspace focuses the address bar while a saved page loads. Hand over once it appears.
      if (restoring.current && edit === null && document.activeElement === address.current)
        focusPage();
      restoring.current = false;
      if (returning.current && document.activeElement === document.body) focusPage();
      returning.current = false;
      // A click on the placeholder kept focus in the shell until the native page returned.
      if (document.activeElement === page.current) focusPage();
      return;
    }
    if (!showing.current.placed) return;
    showing.current.placed = "";
    // While covered, a picture of the page stands in for it.
    const wanted = active && hasPage;
    // Main takes the keyboard back from a hidden page. Hold its place to return it after.
    if (wanted && hasKeyboard.current && document.activeElement === document.body)
      page.current?.focus({ preventScroll: true });
    let current = true;
    void window.bottleneck
      .browser({ action: "hide", id, snapshot: wanted })
      .then((image) => {
        if (current) setSnapshot(wanted && typeof image === "string" ? image : null);
      })
      .catch(console.error);
    return () => {
      current = false;
    };
  }, [shown]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = browserUrl(draft);
    if (!next) {
      setProblem(
        "Enter a web or file address, such as localhost:3000 or file:///path/to/page.html.",
      );
      return;
    }
    setProblem(null);
    setEdit(null);
    void call({ action: "navigate", id, url: next });
  }

  function revert(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape" || edit === null) return;
    // Keep Escape from leaving a task workspace while it only undoes typing.
    event.preventDefault();
    setEdit(null);
    setProblem(null);
  }

  return (
    <section className={styles.browser} aria-label="Browser">
      <form className={styles.toolbar} onSubmit={submit}>
        <ToolbarButton
          label="Back"
          disabled={!state?.canGoBack}
          onClick={() => void call({ action: "back", id })}
        >
          <path d="m15 18-6-6 6-6" />
        </ToolbarButton>
        <ToolbarButton
          label="Forward"
          disabled={!state?.canGoForward}
          onClick={() => void call({ action: "forward", id })}
        >
          <path d="m9 18 6-6-6-6" />
        </ToolbarButton>
        {state?.loading ? (
          <ToolbarButton label="Stop" onClick={() => void call({ action: "stop", id })}>
            <path d="M6 6l12 12" />
            <path d="M18 6 6 18" />
          </ToolbarButton>
        ) : (
          <button
            type="button"
            className={styles.iconButton}
            aria-label="Reload"
            title="Reload (⌘R)"
            disabled={!pageUrl}
            onClick={() => void call({ action: "reload", id })}
          >
            <RefreshIcon />
          </button>
        )}
        <input
          ref={address}
          // Workspace focuses this when the pane has no page yet.
          data-pane-focus={hasPage ? undefined : ""}
          className={styles.address}
          value={draft}
          aria-label="Address"
          placeholder="Enter a web address"
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          onChange={(event) => {
            setEdit(event.target.value);
            setProblem(null);
          }}
          onBlur={() => {
            if (edit !== null) {
              setEdit(null);
              setProblem(null);
            }
          }}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={revert}
        />
        <ToolbarButton
          label="Open in your browser"
          disabled={!pageUrl || isModDocsUrl(pageUrl)}
          onClick={() => void call({ action: "external", id })}
        >
          <path d="M14 4h6v6" />
          <path d="M20 4 11 13" />
          <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
        </ToolbarButton>
      </form>
      <div
        ref={page}
        className={styles.page}
        data-pane-focus={hasPage ? "" : undefined}
        tabIndex={-1}
        onFocus={() => {
          if (showing.current.shown) focusPage();
        }}
        onKeyDown={(event) => {
          // Typing meant for the covered page mustn't run the shell's single-key shortcuts.
          if (!shown && hasPage && isPlain(event.nativeEvent) && event.key !== "Escape")
            event.preventDefault();
        }}
        onClick={(event) => {
          if (shown || !active || !hasPage || covered) return;
          if (event.target !== event.currentTarget && !(event.target instanceof HTMLImageElement))
            return;
          const placeholder = event.currentTarget;
          placeholder.focus();
          for (const card of overlappingElements(placeholder, "[data-toast-card]")) {
            const id = card.dataset.toastCard;
            if (id) dismissToast?.(id);
          }
        }}
      >
        {snapshot && <img className={styles.snapshot} src={snapshot} alt="" draggable={false} />}
        {problem && (
          <p className={styles.status} role="alert">
            {problem}
          </p>
        )}
        {!problem && state?.error && (
          <div className={styles.status} role="alert">
            <p>Couldn't open {state.url}.</p>
            <p>{state.error}</p>
            <button type="button" onClick={() => void call({ action: "reload", id })}>
              Try again
            </button>
          </div>
        )}
        {!problem && !pageUrl && (
          <p className={styles.status}>
            Enter a web address, such as <code>localhost:3000</code>, to open it here.
          </p>
        )}
      </div>
    </section>
  );
}

function ToolbarButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {children}
      </svg>
    </button>
  );
}
