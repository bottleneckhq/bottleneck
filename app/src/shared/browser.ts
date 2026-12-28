import { z } from "zod";

/** Pages opened in the Browser pane keep their cookies and sign-ins in this session. */
export const browserPartition = "persist:browser";

/** This address identifies the bundled document inside a Browser pane. */
export const modDocsUrl = "https://docs.bottleneck.invalid/mods/";

export function isModDocsUrl(url: string): boolean {
  return url === modDocsUrl || url.startsWith(`${modDocsUrl}#`);
}

export const maxBrowserUrlLength = 8192;
const view = { id: z.uuid() };
const bounds = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
});

/** The shell's requests to main for one Browser pane's page. */
export const browserRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("open"),
    ...view,
    url: z.string().max(maxBrowserUrlLength).optional(),
  }),
  z.object({ action: z.literal("navigate"), ...view, url: z.string().max(maxBrowserUrlLength) }),
  z.object({ action: z.literal("back"), ...view }),
  z.object({ action: z.literal("forward"), ...view }),
  z.object({ action: z.literal("reload"), ...view }),
  z.object({ action: z.literal("stop"), ...view }),
  z.object({ action: z.literal("focus"), ...view }),
  z.object({ action: z.literal("external"), ...view }),
  z.object({ action: z.literal("close"), ...view }),
  // Shows the page over the pane's page area, in CSS pixels from the window's top left.
  z.object({ action: z.literal("show"), ...view, bounds }),
  // Hides the page. With `snapshot`, main first returns a PNG data URL of what it showed.
  z.object({ action: z.literal("hide"), ...view, snapshot: z.boolean() }),
]);

export type BrowserRequest = z.infer<typeof browserRequestSchema>;

export interface BrowserState {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  /** Why the page couldn't load, or null. */
  error: string | null;
}

/** Shell shortcuts a focused page passes to the shell, which never sees its keys otherwise. */
export interface BrowserShortcut {
  key: string;
  code: string;
  shiftKey: boolean;
}

export type BrowserEvent =
  | { id: string; type: "state"; state: BrowserState }
  | { id: string; type: "focus" }
  | { id: string; type: "shortcut"; shortcut: BrowserShortcut };

/** A file on this computer. A `file:` address naming another host would reach a network share. */
export function isLocalFileUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "file:" && url.host === "";
  } catch {
    return false;
  }
}

/**
 * Web pages and local files only: other schemes, and credentials that disguise the real host,
 * are refused.
 */
export function isBrowsableUrl(value: string): boolean {
  if (isLocalFileUrl(value)) return true;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

const localHost =
  /^(localhost|[^/:]+\.localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i;

/**
 * What the address bar opens for typed text, or null for text that isn't a web or file address.
 * Local addresses default to http, since dev servers rarely have certificates, and
 * everything else to https. `:3000` is short for localhost.
 */
export function browserUrl(input: string): string | null {
  let text = input.trim();
  // File names often have spaces, which a pasted address may not have encoded.
  if (/^file:\/\//i.test(text)) return isLocalFileUrl(text) ? new URL(text).href : null;
  if (!text || /\s/.test(text)) return null;
  if (/^:\d+([/?#]|$)/.test(text)) text = `localhost${text}`;
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(text)) {
    const local = localHost.test(text);
    const host = /^[^/?#]*/.exec(text)?.[0] ?? "";
    // Without a dot or port this is more likely a typo or search than a host.
    if (!local && !host.includes(".") && !/:\d+$/.test(host)) return null;
    text = `${local ? "http" : "https"}://${text}`;
  }
  return isBrowsableUrl(text) ? new URL(text).href : null;
}

/** Keys the shell handles with Cmd/Ctrl. The page keeps editing keys such as copy and undo. */
export function forwardedShortcut(input: {
  key: string;
  code: string;
  shift: boolean;
}): BrowserShortcut | null {
  const { key, code, shift } = input;
  const shortcut = { key, code, shiftKey: shift };
  if (code === "BracketLeft" || code === "BracketRight") return shortcut;
  if (!shift && /^Digit[1-9]$/.test(code)) return shortcut;
  const lower = key.toLowerCase();
  if (lower === "d") return shortcut;
  if (!shift && [",", "b", "j", "k", "n", "p", "t", "u", "l"].includes(lower)) return shortcut;
  return null;
}
