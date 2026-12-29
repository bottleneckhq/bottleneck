import { isLocalFileUrl, maxBrowserUrlLength } from "../../../shared/browser";
import type { FileSelection } from "../../../shared/files";
import type { OpenFileWhere } from "../../../shared/ipc";
import { initialLinkPreferences, type LinkPreferences } from "./preferences";

/**
 * How a link in agent output opens: `web` in the user's browser, `file` through main,
 * which resolves files for an in-app preview or uses the OS for other targets.
 */
export function linkKind(href: string): "web" | "file" | null {
  if (isWebLink(href)) return "web";
  if (href === "" || href.startsWith("#")) return null;
  if (/^file:/i.test(href)) return "file";
  // Other schemes, such as mailto: or plugin://, are inert. A one-letter scheme is a Windows
  // drive, and digits after the colon are a line number, as in `main.go:38`.
  const scheme = /^([a-z][a-z\d+.-]*):(.?)/i.exec(href);
  if (scheme && scheme[1]!.length > 1 && !/\d/.test(scheme[2]!)) return null;
  return "file";
}

/** Opens a file link the usual way, or where asked. `source` is its text in Files. */
export type OpenFileLink = (href: string, where?: "source" | OpenFileWhere) => void;

export type LinkAction = { label: string; run: () => void | Promise<void> };

/** What a link's context menu offers, the preferred way first. A click does the first action. */
export function linkActions(
  href: string,
  {
    openInPane,
    openFile,
    preferences = initialLinkPreferences,
  }: {
    openInPane?: ((url: string) => void) | undefined;
    openFile?: OpenFileLink | undefined;
    preferences?: LinkPreferences;
  },
): LinkAction[] {
  const copy = (label: string, text: string): LinkAction => ({
    label,
    run: () => navigator.clipboard.writeText(text),
  });
  const kind = linkKind(href);
  if (kind === "web") {
    // Browser panes save the normalized address, which finds a pane already showing it.
    const url = new URL(href).href;
    const browser: LinkAction = {
      label: "Open in your browser",
      // Main denies the window and opens the address in the user's browser.
      run: () => void window.open(url, "_blank", "noreferrer"),
    };
    const copyLink = copy("Copy link", href);
    if (!openInPane || url.length > maxBrowserUrlLength) return [browser, copyLink];
    const pane: LinkAction = { label: "Open in split pane", run: () => openInPane(url) };
    return preferences.web === "pane" ? [pane, browser, copyLink] : [browser, pane, copyLink];
  }
  if (kind !== "file") return [];
  const html = /\.html?(?:[?#:]|$)/i.test(href);
  const copyPath = copy("Copy path", linkPath(href));
  if (!openFile) return [copyPath];
  const defaultApp: LinkAction = {
    label: "Open in default app",
    run: () => openFile(href, "defaultApp"),
  };
  const preferDefaultApp = preferences.file === "defaultApp";
  const inApp: LinkAction[] = [
    // Other files can open in Files or, without a preview, in their default app.
    {
      label: html ? "Open in split pane" : preferDefaultApp ? "Open in Files" : "Open",
      run: () => openFile(href),
    },
    ...(html ? [{ label: "Open source in Files", run: () => openFile(href, "source") }] : []),
  ];
  return [
    ...(preferDefaultApp ? [defaultApp, ...inApp] : [...inApp, defaultApp]),
    {
      label: /Mac/.test(navigator.userAgent) ? "Show in Finder" : "Show in file manager",
      run: () => openFile(href, "folder"),
    },
    copyPath,
  ];
}

/** The path as it would be typed: Markdown links are percent-encoded. */
function linkPath(href: string): string {
  const path = href.replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, "");
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export type TaskFilePreview =
  | { kind: "files"; selection: Extract<FileSelection, { kind: "link" }> }
  | { kind: "browser"; url: string };

export async function openTaskFileLink(
  taskId: string,
  href: string,
): Promise<TaskFilePreview | null> {
  const selection = { kind: "link", href } as const;
  const bridge = window.bottleneck;
  const document = await bridge
    .readFileDocument({ scope: { taskId }, selection })
    .catch(() => null);
  if (document) {
    const url = htmlFileUrl(document.path, href);
    return url ? { kind: "browser", url } : { kind: "files", selection };
  }
  // Main also handles Markdown outside the text preview limits, OS opens, and missing files.
  return (await bridge.openFile(taskId, href)) ? { kind: "files", selection } : null;
}

function htmlFileUrl(path: string, href: string): string | null {
  if (!/\.html?$/i.test(path)) return null;
  // The resolver returns native absolute paths. Encode each component before creating a URL
  // so filename characters such as '#' and '%' do not become URL syntax.
  const drive = /^[a-z]:[\\/]/i.test(path);
  if (!drive && !path.startsWith("/")) return null;
  const pathname = drive ? path.slice(2).replaceAll("\\", "/") : path;
  const encoded = pathname.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`file://${drive ? `/${path.slice(0, 2)}` : ""}${encoded}`);
  if (/^file:/i.test(href)) {
    const original = new URL(href);
    url.search = original.search;
    url.hash = original.hash;
  } else {
    const index = href.indexOf("#");
    if (index !== -1) {
      const hash = href.slice(index);
      let decoded = hash;
      try {
        decoded = decodeURI(hash);
      } catch {
        // The resolver treats malformed escapes literally.
      }
      if (!path.endsWith(decoded)) url.hash = hash;
    }
  }
  return url.href.length <= maxBrowserUrlLength && isLocalFileUrl(url.href) ? url.href : null;
}

function isWebLink(href: string): boolean {
  try {
    const url = new URL(href);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}
