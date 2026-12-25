import { API_VERSION, operations } from "#api";
import { Marked } from "marked";
import { toJSONSchema } from "zod";

import authoringGuide from "../../../docs/app-v1/mod-authoring.md?raw";
import usageGuide from "../../../docs/app-v1/mod-usage.md?raw";
import { MOD_API_VERSION } from "../contract/mod/index.js";
import { modDocsUrl } from "../shared/browser.js";

const markdown = new Marked({
  async: false,
  renderer: {
    heading({ depth, text, tokens }) {
      const id = text
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .replace(/\s+/g, "-");
      return `<h${depth} id="${id}">${this.parser.parseInline(tokens)}</h${depth}>`;
    },
    link({ href, tokens }) {
      // The guide also works in the repo, where it can link to implementation files.
      const text = this.parser.parseInline(tokens);
      const link = href === "mod-usage.md" ? "#agentsusage" : href;
      if (link.startsWith("#")) return `<a href="${new URL(link, modDocsUrl).href}">${text}</a>`;
      return /^https?:\/\//.test(link) ? false : text;
    },
  },
});

function schemaBlock(schema: object): string {
  return JSON.stringify(schema, null, 2)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function modDocumentationHtml(appVersion: string): string {
  const entries = Object.entries(operations).sort(([a], [b]) => a.localeCompare(b));
  const index = entries.map(
    ([name]) => `<li><a href="${modDocsUrl}#operation-${name}">${name}</a></li>`,
  );
  const reference = entries.map(([name, { input, output }]) => {
    const opens = name === "agents.usage" ? " open" : "";
    return `<section id="operation-${name}"><details${opens}>
      <summary><code>${name}</code></summary>
      <h3>Input</h3><pre><code>${schemaBlock(toJSONSchema(input, { io: "input" }))}</code></pre>
      <h3>Output</h3><pre><code>${schemaBlock(toJSONSchema(output, { io: "output" }))}</code></pre>
    </details></section>`;
  });
  const version = appVersion.replace(/[^0-9a-z.+-]/gi, "");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Mod documentation</title>
<style>
  :root { color-scheme: light dark; font: 16px/1.6 system-ui, sans-serif; }
  body { box-sizing: border-box; margin: auto; max-width: 78ch; padding: 2rem 1.5rem 4rem; }
  ul.index { columns: 2 18rem; }
  nav a { margin-right: 1rem; }
  a { color: LinkText; }
  pre, details { background: color-mix(in srgb, CanvasText 7%, Canvas); padding: .75rem; }
  pre { overflow: auto; }
  details { margin: .5rem 0; }
  summary { cursor: pointer; }
  section:target { outline: 2px solid Highlight; }
  table { display: block; overflow: auto; border-collapse: collapse; }
  th, td { border-bottom: 1px solid GrayText; text-align: left; padding: .25rem .75rem; }
</style></head>
<body>
<h1>Mod documentation</h1>
<p>Bottleneck ${version} · Domain API ${API_VERSION} · Mod API ${MOD_API_VERSION}</p>
<nav aria-label="Sections">
  <a href="${modDocsUrl}#operations">API reference</a>
  <a href="${modDocsUrl}#agentsusage">Usage example</a>
  <a href="${modDocsUrl}#creating-mods-for-users">Authoring guide</a>
</nav>
<h2 id="operations">API reference</h2>
<p>Declare the operations you use in the manifest and call them with
<code>window.bottleneckMod.api.call(operation, input)</code>.
Use <code>sdk.storage</code> for mod settings. Its methods require the corresponding
<code>settings.get</code> and <code>settings.update</code> declarations.</p>
<ul class="index">${index.join("")}</ul>
${reference.join("")}
${markdown.parse(usageGuide, { async: false })}
${markdown.parse(authoringGuide, { async: false })}
</body></html>`;
}
