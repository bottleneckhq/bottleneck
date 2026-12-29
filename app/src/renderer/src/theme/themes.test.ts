import { describe, expect, test } from "vitest";

import { builtinThemes, defaultThemeId, findTheme, readThemeId, resolveTheme } from "./themes";

describe("built-in themes", () => {
  test("ship the themes with unique ids and Bottleneck first as the default", () => {
    expect(builtinThemes.map((theme) => theme.id)).toEqual([
      "bottleneck",
      "soft-dark",
      "bottleneck-light",
      "graphite",
      "black",
      "midnight",
      "ember",
      "phosphor",
      "amber",
      "solarized",
      "solarized-dark",
      "copper-dark",
      "copper-light",
      "iris-dark",
      "iris-light",
      "harbor-dark",
      "harbor-light",
      "mono",
      "graphite-mono",
      "glass",
    ]);
    expect(defaultThemeId).toBe("bottleneck");
  });

  test("every theme resolves to the same set of variables and switches", () => {
    const [first, ...rest] = builtinThemes.map(resolveTheme);
    for (const resolved of rest) {
      expect(Object.keys(resolved.vars).sort()).toEqual(Object.keys(first?.vars ?? {}).sort());
      expect(Object.keys(resolved.flags).sort()).toEqual(Object.keys(first?.flags ?? {}).sort());
    }
  });
});

describe("resolveTheme", () => {
  test("derives panels, shape, and component switches from the record", () => {
    const glass = resolveTheme(findTheme("glass"));
    expect(glass.vars["--surface"]).toBe("color-mix(in srgb, #2a2545 35%, transparent)");
    expect(glass.vars["--bg-image"]).toContain("radial-gradient");
    expect(glass.flags["data-blur"]).toBe("on");

    const black = resolveTheme(findTheme("black"));
    expect(black.vars["--radius-control"]).toBe("999px");
    expect(black.flags["data-button"]).toBe("inverted");

    const phosphor = resolveTheme(findTheme("phosphor"));
    expect(phosphor.vars["--border-style"]).toBe("dashed");
    expect(phosphor.flags["data-badge"]).toBe("bracket");
  });

  test("derives the light or dark scheme from the background", () => {
    expect(resolveTheme(findTheme("solarized")).flags["data-scheme"]).toBe("light");
    expect(resolveTheme(findTheme("solarized-dark")).flags["data-scheme"]).toBe("dark");
    expect(resolveTheme(findTheme("soft-dark")).flags["data-scheme"]).toBe("dark");
  });

  test.each(["copper", "iris", "harbor"])("%s offers light and dark themes", (family) => {
    for (const scheme of ["light", "dark"]) {
      const id = `${family}-${scheme}`;
      expect(readThemeId({ id })).toBe(id);
      expect(resolveTheme(findTheme(id)).flags["data-scheme"]).toBe(scheme);
    }
  });

  test("keeps opaque panels and a flat background when effects are off", () => {
    const graphite = resolveTheme(findTheme("graphite"));
    expect(graphite.vars["--surface"]).toBe("#171a20");
    expect(graphite.vars["--bg-image"]).toBe("#0f1115");
    expect(graphite.flags["data-blur"]).toBe("off");
  });
});

describe("readThemeId", () => {
  test.each([
    ["gruvbox-dark", "copper-dark"],
    ["gruvbox-light", "copper-light"],
    ["tokyonight-dark", "iris-dark"],
    ["tokyonight-light", "iris-light"],
    ["one-dark", "harbor-dark"],
    ["one-light", "harbor-light"],
  ])("restores a saved %s selection as %s", (previousId, currentId) => {
    expect(readThemeId({ id: previousId })).toBe(currentId);
  });

  test("reads a known theme id from the setting value", () => {
    expect(readThemeId({ id: "ember" })).toBe("ember");
  });

  test("falls back to the default for missing, malformed, or unknown values", () => {
    for (const value of [null, "ember", ["ember"], {}, { id: 3 }, { id: "neon" }])
      expect(readThemeId(value)).toBe(defaultThemeId);
  });

  test("findTheme falls back to the default theme", () => {
    expect(findTheme("neon").id).toBe(defaultThemeId);
  });
});
