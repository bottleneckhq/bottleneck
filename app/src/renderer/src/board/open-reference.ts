import { createContext, useContext } from "react";

import type { Reference } from "../../../shared/task-references";

export type OpenReference = (reference: Reference) => void;

/** Opens a task or epic in place of what is shown. */
export const ReferenceNavigation = createContext<OpenReference | undefined>(undefined);

/** Opens a task or epic in a new workspace tab. Absent until the saved tabs load. */
export const ReferenceTab = createContext<OpenReference | undefined>(undefined);

/** Opens a task or epic beside the content that links to it. Absent where there are no panes. */
export const OpenReferenceInPane = createContext<OpenReference | undefined>(undefined);

/**
 * For a click on a link to a task or epic: Cmd/Ctrl+click opens it in a new tab. Returns
 * whether it did, so the link opens the usual way otherwise.
 */
export function useOpenInTab() {
  const open = useContext(ReferenceTab);
  return (event: { metaKey: boolean; ctrlKey: boolean }, reference: Reference): boolean => {
    if (!open || !(event.metaKey || event.ctrlKey)) return false;
    open(reference);
    return true;
  };
}
