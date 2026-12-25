/**
 * How a link in agent output opens: `web` in the user's browser, `file` through main,
 * which previews supported text files or uses the OS for other targets. Other schemes stay inert.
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
