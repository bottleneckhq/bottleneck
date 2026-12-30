import type { Run } from "#schema";
import { useCallback, useEffect, useRef, useState } from "react";

import type { SideChat, SideExchange } from "../../../shared/side-chats";
import { forkAgent } from "./fork-task";
import type { AgentDefaults } from "./preferences";

/** What the side panel shows: a saved chat, or a new one with a null `chatId`. */
export interface SideView {
  chatId: string | null;
  /** The response a new chat is about, and the part of it that was selected. */
  responseId: string | null;
  quote: string | null;
}

const newChat: SideView = { chatId: null, responseId: null, quote: null };

const stateLabels: Record<SideExchange["state"], string | null> = {
  answering: "Answering…",
  answered: null,
  stopped: "Stopped",
  failed: "Not answered",
};

const isAnswering = (chats: readonly SideChat[]) =>
  chats.some(({ exchanges }) => exchanges.some(({ state }) => state === "answering"));

/** A task's side questions and the panel that shows them. The panel closes when the task changes. */
export function useSideChats(
  taskId: string | undefined,
  /** The task is on screen, so answers are worth checking for. */
  active: boolean,
  lastRun: Run | undefined,
  defaults: AgentDefaults,
) {
  const [saved, setSaved] = useState<{ taskId: string; chats: SideChat[] } | null>(null);
  const [shown, setShown] = useState<{ taskId: string; view: SideView } | null>(null);
  const [draft, setDraft] = useState("");
  const chats = saved && saved.taskId === taskId ? saved.chats : [];
  const view = shown && shown.taskId === taskId ? shown.view : null;
  const latest = useRef(0);

  const load = useCallback(async () => {
    if (!taskId) return;
    const request = ++latest.current;
    const next = await window.bottleneck.sideChat({ action: "list", taskId });
    // A question asked since then has a newer list.
    if (request === latest.current) setSaved({ taskId, chats: next });
  }, [taskId]);

  useEffect(() => {
    if (active) void load().catch(console.error);
  }, [active, load]);
  const answering = isAnswering(chats);
  useEffect(() => {
    if (!active || !answering) return;
    const poll = window.setInterval(() => void load().catch(console.error), 500);
    return () => window.clearInterval(poll);
  }, [active, answering, load]);

  function show(next: SideView) {
    if (taskId) setShown({ taskId, view: next });
  }

  async function ask(question: string, from: SideView): Promise<void> {
    if (!taskId) throw new Error("Send a message before asking a side question.");
    const known = new Set(chats.map(({ id }) => id));
    const agent = lastRun && forkAgent(lastRun, defaults);
    const request = ++latest.current;
    const next = await window.bottleneck.sideChat({
      action: "ask",
      taskId,
      question,
      ...(from.chatId && { chatId: from.chatId }),
      ...(from.responseId && { responseId: from.responseId }),
      ...(from.quote && { quote: from.quote }),
      fallback: {
        provider: agent?.provider ?? defaults.provider,
        model: agent?.model ?? null,
        effortLevel: agent?.effortLevel ?? null,
      },
    });
    if (request === latest.current) setSaved({ taskId, chats: next });
    const chatId = from.chatId ?? next.filter(({ id }) => !known.has(id)).at(-1)?.id ?? null;
    setShown({ taskId, view: { ...newChat, chatId } });
  }

  return {
    chats,
    view,
    /** The panel's unsent question, kept while the panel is closed. */
    draft,
    setDraft,
    show,
    startNew: () => show(newChat),
    close: () => setShown(null),
    ask,
    /** `/btw` alone reopens the latest side question, or starts one. */
    async askFromReply(question: string) {
      if (question) await ask(question, newChat);
      else if (taskId) show({ ...newChat, chatId: chats.at(-1)?.id ?? null });
      else throw new Error("Send a message before asking a side question.");
    },
    async stop(chatId: string) {
      if (!taskId) return;
      await window.bottleneck.sideChat({ action: "stop", taskId, chatId });
      await load();
    },
    status(chatId: string): string | null {
      const last = chats.find(({ id }) => id === chatId)?.exchanges.at(-1);
      return last ? stateLabels[last.state] : null;
    },
  };
}
export type SideChatsState = ReturnType<typeof useSideChats>;
