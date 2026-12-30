import { createContext, useCallback, useState } from "react";

import type { ToastKind, ToastNotice } from "./task-toasts";

export interface Toast extends ToastNotice {
  id: string;
}

export type PublishToast = (notice: ToastNotice, replaceId?: string) => string;
export const ToastPublisher = createContext<PublishToast | undefined>(undefined);
export const ToastDismiss = createContext<((id: string) => void) | undefined>(undefined);

/** `shows` says whether the user wants a kind of toast, and must keep its identity. */
export function useToasts(shows: (kind: ToastKind) => boolean) {
  const [state, setState] = useState<{ toasts: Toast[]; announcement?: Toast }>({ toasts: [] });
  const publish = useCallback<PublishToast>(
    (notice, replaceId) => {
      const id = replaceId ?? globalThis.crypto.randomUUID();
      if (notice.kind && !shows(notice.kind)) return id;
      const toast = { ...notice, id };
      setState((current) => ({
        toasts: [...current.toasts.filter((item) => item.id !== id), toast].slice(-3),
        announcement: toast,
      }));
      return id;
    },
    [shows],
  );
  const dismiss = useCallback((id: string) => {
    setState((current) => ({
      ...current,
      toasts: current.toasts.filter((toast) => toast.id !== id),
    }));
  }, []);
  return { ...state, publish, dismiss };
}
