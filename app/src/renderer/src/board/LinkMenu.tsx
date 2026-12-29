import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";

import styles from "../App.module.css";
import { linkActions, linkKind, type LinkAction, type OpenFileLink } from "./links";
import { initialLinkPreferences, type LinkPreferences } from "./preferences";
import { errorMessage } from "./task-display";

type OpenMenu = {
  source: HTMLAnchorElement;
  actions: LinkAction[];
  /** Where the pointer was. Without it, the menu opens under the link. */
  point?: { x: number; y: number };
};

const LinkMenuContext = createContext<((menu: OpenMenu) => void) | null>(null);

const LinkPreferencesContext = createContext(initialLinkPreferences);

/** Opens a web page beside the content that links to it. Absent where there are no panes. */
export const OpenLinkInPane = createContext<((url: string) => void) | undefined>(undefined);

/** A web or file link that opens the way the user prefers, with a context menu of the others. */
export function MenuLink({
  href,
  openFile,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string;
  openFile?: OpenFileLink | undefined;
}) {
  const open = useContext(LinkMenuContext);
  const openInPane = useContext(OpenLinkInPane);
  const preferences = useContext(LinkPreferencesContext);
  const actions = () => linkActions(href, { openInPane, openFile, preferences });
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        // The anchor itself opens web links in the browser, as Cmd/Ctrl+click always does.
        if (linkKind(href) === "web" && (event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        void actions()[0]?.run();
      }}
      onContextMenu={(event) => {
        if (!open) return;
        event.preventDefault();
        const point = event.button === 0 ? {} : { point: { x: event.clientX, y: event.clientY } };
        open({ source: event.currentTarget, actions: actions(), ...point });
      }}
      onKeyDown={(event) => {
        if (!open || event.nativeEvent.isComposing) return;
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        open({ source: event.currentTarget, actions: actions() });
      }}
    />
  );
}

/** Holds the preferences and the one menu that every link inside it shares. */
export function LinkMenu({
  children,
  preferences,
  onError,
}: {
  children: ReactNode;
  preferences: LinkPreferences;
  onError: (message: string) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element || !menu) return;
    element.hidePopover();
    menu.source.focus({ preventScroll: true });
    element.showPopover();
    const anchor = menu.source.getBoundingClientRect();
    const { x, y } = menu.point ?? { x: anchor.left, y: anchor.bottom };
    const edge = 4;
    element.style.left = `${Math.max(edge, Math.min(x, window.innerWidth - element.offsetWidth - edge))}px`;
    element.style.top = `${Math.max(edge, Math.min(y, window.innerHeight - element.offsetHeight - edge))}px`;
    element.querySelector("button")?.focus({ preventScroll: true });
  }, [menu]);

  function close() {
    panel.current?.hidePopover();
    menu?.source.focus({ preventScroll: true });
  }

  return (
    <LinkMenuContext value={setMenu}>
      <LinkPreferencesContext value={preferences}>{children}</LinkPreferencesContext>
      <div
        ref={panel}
        popover="hint"
        role="menu"
        aria-label="Link actions"
        className={`${styles.taskIdMenu} ${styles.linkMenu}`}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" || event.key === "Tab") {
            event.preventDefault();
            close();
            return;
          }
          const items = [...event.currentTarget.querySelectorAll("button")];
          const index = items.findIndex((item) => item === document.activeElement);
          const next = {
            ArrowDown: (index + 1) % items.length,
            ArrowUp: (index - 1 + items.length) % items.length,
            Home: 0,
            End: items.length - 1,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          items[next]?.focus({ preventScroll: true });
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.hidePopover();
        }}
      >
        {menu?.actions.map(({ label, run }) => (
          <button
            key={label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            onClick={async () => {
              close();
              try {
                await run();
              } catch (reason) {
                onError(errorMessage(reason));
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </LinkMenuContext>
  );
}
