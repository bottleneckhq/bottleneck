import { describe, expect, test } from "vitest";

import {
  colorSchemes,
  findColorScheme,
  findInterfaceStyle,
  interfaceStyles,
  readAppearance,
  resolveTheme,
} from "./themes";

describe("appearance", () => {
  test("ships unique schemes without a separate Graphite Mono palette", () => {
    const ids = colorSchemes.map((scheme) => scheme.id);
    expect(ids).toHaveLength(19);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("graphite-mono");
  });

  test("every combination resolves the same variables and switches", () => {
    const baseline = resolveTheme(findColorScheme(null), interfaceStyles["square-mono"]);
    for (const scheme of colorSchemes) {
      for (const style of Object.values(interfaceStyles)) {
        const resolved = resolveTheme(scheme, style);
        expect(Object.keys(resolved.vars)).toEqual(Object.keys(baseline.vars));
        expect(Object.keys(resolved.flags)).toEqual(Object.keys(baseline.flags));
      }
    }
  });

  test("changes style without changing palette colors or the native color scheme", () => {
    const copper = findColorScheme("copper-light");
    const square = resolveTheme(copper, interfaceStyles["square-mono"]);
    const rounded = resolveTheme(copper, interfaceStyles.rounded);
    expect(square.vars["--radius"]).toBe("0px");
    expect(rounded.vars["--radius"]).toBe("8px");
    expect(square.vars["--font"]).not.toBe(rounded.vars["--font"]);
    expect(square.vars["--bg"]).toBe(rounded.vars["--bg"]);
    expect(square.vars["--accent"]).toBe(rounded.vars["--accent"]);
    expect(square.flags["data-scheme"]).toBe("light");
    expect(rounded.flags["data-scheme"]).toBe("light");
  });

  test("changes palette without changing the selected style", () => {
    const style = interfaceStyles["square-mono"];
    const copper = resolveTheme(findColorScheme("copper-light"), style);
    const iris = resolveTheme(findColorScheme("iris-dark"), style);
    expect(iris.vars["--bg"]).not.toBe(copper.vars["--bg"]);
    expect(iris.vars["--radius"]).toBe(copper.vars["--radius"]);
    expect(iris.vars["--font"]).toBe(copper.vars["--font"]);
    expect(iris.flags["data-badge"]).toBe("bracket");
    expect(iris.flags["data-scheme"]).toBe("dark");
  });

  test("applies Glass effects to other palettes and keeps flat palettes when using Soft Rounded", () => {
    const graphite = findColorScheme("graphite");
    const glass = resolveTheme(graphite, interfaceStyles.glass);
    expect(glass.vars["--surface"]).toBe("color-mix(in srgb, #171a20 35%, transparent)");
    expect(glass.vars["--bg-image"]).toContain(graphite.colors.accent);
    expect(glass.flags["data-blur"]).toBe("on");

    const flat = resolveTheme(findColorScheme("glass"), interfaceStyles.rounded);
    expect(flat.vars["--surface"]).toBe("#2a2545");
    expect(flat.vars["--bg-image"]).toBe("#0d0b16");
    expect(flat.flags["data-blur"]).toBe("off");
  });
});

describe("readAppearance", () => {
  test.each([
    ["bottleneck", "bottleneck", "square-mono"],
    ["soft-dark", "soft-dark", "square-sans"],
    ["black", "black", "pill"],
    ["midnight", "midnight", "highlight"],
    ["ember", "ember", "editorial"],
    ["phosphor", "phosphor", "terminal"],
    ["amber", "amber", "terminal"],
    ["solarized", "solarized", "square-mono"],
    ["mono", "mono", "mono-inverted"],
    ["graphite-mono", "graphite", "square-mono"],
    ["glass", "glass", "glass"],
    ["gruvbox-dark", "copper-dark", "rounded"],
    ["gruvbox-light", "copper-light", "rounded"],
    ["tokyonight-dark", "iris-dark", "rounded"],
    ["tokyonight-light", "iris-light", "rounded"],
    ["one-dark", "harbor-dark", "rounded"],
    ["one-light", "harbor-light", "rounded"],
  ])("restores the original appearance of %s", (previousId, id, styleId) => {
    expect(readAppearance({ id: previousId })).toEqual({ id, styleId });
  });

  test("uses an explicitly saved style and falls back for an unknown style", () => {
    const id = "glass";
    expect(readAppearance({ id, styleId: "rounded" })).toEqual({ id, styleId: "rounded" });
    expect(readAppearance({ id, styleId: "constructor" })).toEqual({ id, styleId: "glass" });
    expect(findInterfaceStyle("constructor")).toBe(interfaceStyles.rounded);
  });

  test("falls back to Bottleneck Square Mono for missing, malformed, or unknown values", () => {
    for (const value of [null, "ember", ["ember"], {}, { id: 3 }, { id: "neon" }]) {
      expect(readAppearance(value)).toEqual({ id: "bottleneck", styleId: "square-mono" });
    }
  });
});
