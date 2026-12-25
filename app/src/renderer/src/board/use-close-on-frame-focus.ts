import { useEffect, type RefObject } from "react";

/** Closes an open popover when a mod's frame takes focus. */
export function useCloseOnFrameFocus(menu: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return;
    // Clicks inside a mod's frame never reach this document; they only blur the window.
    const closeOnFrameFocus = () => {
      if (document.activeElement instanceof HTMLIFrameElement) menu.current?.hidePopover();
    };
    window.addEventListener("blur", closeOnFrameFocus);
    return () => window.removeEventListener("blur", closeOnFrameFocus);
  }, [menu, open]);
}
