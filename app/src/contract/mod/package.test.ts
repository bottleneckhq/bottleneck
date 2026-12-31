import { expect, test } from "vitest";

import { exampleMod } from "../../renderer/src/mods/example.js";
import { bundledMods } from "./builtin.js";
import { modManifestSchema } from "./index.js";
import { copyableMod, maxModAssetBytes, parseModPackage } from "./package.js";

test("copying exports only metadata and code, preserving source characters exactly", () => {
  const mod = {
    ...exampleMod,
    script: 'const text = "hello \\n 😀 </script>";',
    enabled: false,
    bundled: true,
    inNewPanes: true,
    settings: { private: "secret" },
  };
  const text = copyableMod(mod);
  expect(Object.keys(JSON.parse(text))).toEqual(["manifest", "script", "css"]);
  expect(text).not.toContain("secret");
  expect(parseModPackage(text)).toEqual({
    manifest: mod.manifest,
    script: mod.script,
    css: mod.css,
  });
});

test("CSS is optional, and cannot be silently discarded without a stylesheet declaration", () => {
  const manifest = { ...exampleMod.manifest };
  delete manifest.stylesheet;
  expect(parseModPackage(JSON.stringify({ manifest, script: "// no styles" })).css).toBe("");
  expect(() => parseModPackage(JSON.stringify({ manifest, script: "", css: "body {}" }))).toThrow(
    "stylesheet filename",
  );
});

test("an icon is optional, survives copying, and must be a standalone SVG", () => {
  for (const { manifest } of bundledMods)
    expect(modManifestSchema.parse(manifest).icon).toMatch(/^<svg /);

  const withIcon = (icon: string) => ({
    ...exampleMod,
    manifest: { ...exampleMod.manifest, icon },
  });
  const icon = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M4 4h16"/></svg>\n';
  expect(parseModPackage(copyableMod(withIcon(icon))).manifest.icon).toBe(icon);
  for (const bad of ["", "terminal", "<svg></svg>", icon.replace("M4", "\ud800")])
    expect(() => parseModPackage(JSON.stringify(withIcon(bad)))).toThrow();
});

test("malformed or incomplete pasted text gives an error without executing code", () => {
  for (const text of ["alert('hello')", "{", "null", "{}", '{"script":""}'])
    expect(() => parseModPackage(text)).toThrow();
});

test("JSON escaping does not prevent copying and reimporting assets at the size limit", () => {
  const mod = {
    ...exampleMod,
    script: "\\".repeat(maxModAssetBytes),
    css: "\\".repeat(maxModAssetBytes),
  };
  expect(parseModPackage(copyableMod(mod))).toEqual(mod);
});
