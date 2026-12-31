import { createHash } from "node:crypto";

import { expect, test } from "vitest";

import type { ModPage } from "../../contract/mod/index.js";
import { codeDiffMod } from "../../renderer/mods/code-diff/manifest.js";
import {
  modBootstrapHash,
  modBootstrapScript,
  modDocument,
} from "../../renderer/src/mods/document.js";

test("the shell and frame allow exactly the fixed inline bootstrap", () => {
  expect(createHash("sha256").update(modBootstrapScript).digest("base64")).toBe(modBootstrapHash);
  const page: ModPage = {
    manifest: codeDiffMod.manifest,
    script: "arbitrary mod code",
    css: "",
    enabled: true,
    bundled: true,
    inNewPanes: true,
  };
  const html = modDocument(page);
  expect(html).toContain(`script-src blob: 'sha256-${modBootstrapHash}'`);
  expect(html).toContain(`form-action 'none'; base-uri 'none'`);
  expect(html).not.toContain("unsafe-eval");
  expect(html).not.toContain("arbitrary mod code");
});

test("mod assets cannot insert extra scripts into the frame document", () => {
  const html = modDocument({
    manifest: codeDiffMod.manifest,
    script: '</script><script>alert("mod")</script>',
    css: '</style><script>alert("css")</script>',
    enabled: true,
    bundled: false,
    inNewPanes: true,
  });
  expect(html.replace(/<style>[\s\S]*?<\/style>/g, "").match(/<script>/g)).toHaveLength(1);
  expect(html.match(/<\/style>/g)).toHaveLength(1);
  expect(html).not.toContain('alert("mod")');
});
