/** Frames in mods or other windows do not inherit the app window's API access. */
export function isTrustedAppSender(
  senderId: number,
  frame: { parent: unknown; url: string } | null,
  windowId: number,
  isTrustedUrl: (url: string) => boolean,
): boolean {
  return (
    senderId === windowId && frame !== null && frame.parent === null && isTrustedUrl(frame.url)
  );
}

/** True for the app's own pages: the dev server in development, the bundled files otherwise. */
export function isTrustedAppUrl(
  url: string,
  devServerUrl: string | undefined,
  rendererFileUrl: string,
): boolean {
  if (devServerUrl) return sameOrigin(url, devServerUrl);
  return url.split(/[?#]/)[0] === rendererFileUrl;
}

/**
 * Web links the user clicks open in their browser, including links in agent responses.
 * Other schemes, and URLs with embedded credentials that disguise the real host, are blocked.
 */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    const expected = new URL(b);
    return (
      (expected.protocol === "http:" || expected.protocol === "https:") &&
      new URL(a).origin === expected.origin
    );
  } catch {
    return false;
  }
}
