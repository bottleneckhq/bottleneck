import type { ModPage } from "../../../contract/mod/index.js";

/** This fixed bootstrap is the only inline script allowed by the shell's CSP. */
export const modBootstrapScript = `window.addEventListener("message", async function bootstrap(event) {
  if (event.source !== parent || event.data?.type !== "bootstrap") return;
  window.removeEventListener("message", bootstrap);
  const load = (code) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => { URL.revokeObjectURL(url); resolve(); };
    script.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Could not load mod code")); };
    document.body.append(script);
  });
  try {
    await load(event.data.sdk);
    await load(event.data.script);
    window.dispatchEvent(new Event("bottleneck-mod-ready"));
  } catch (error) {
    parent.postMessage({ type: "error", message: String(error) }, "*");
  }
});`;

// Checked against the bootstrap source by document.test.ts.
export const modBootstrapHash = "Jr6530jvgzi2d0wHKDs1s+gSnyjjryNyFHjgzf0ctrU=";

/** Bundles create their script URLs inside the opaque frame, never in the shell. */
export function modDocument(page: ModPage): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src blob: 'sha256-${modBootstrapHash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"><style>${page.css.replace(/<\/style/gi, "<\\/style")}</style></head><body><div id="root"></div><script>${modBootstrapScript}</script></body></html>`;
}
