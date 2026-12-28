import { isLocalFileUrl, maxBrowserUrlLength } from "../../../shared/browser";
import type { FileSelection } from "../../../shared/files";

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
