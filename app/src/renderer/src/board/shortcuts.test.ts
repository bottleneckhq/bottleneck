import { afterEach, describe, expect, it, vi } from "vitest";

import {
  adjacentPage,
  isFocusInput,
  listedShortcuts,
  nextCatalogEffort,
  nextCatalogModel,
  nextProvider,
  numberedPage,
  pageNumber,
  pageStep,
  paneStep,
} from "./shortcuts";
import type { AgentCatalog } from "./agent-catalog";

it("lists the journal's keybinds only while it is on", () => {
  const journal = (on: boolean) =>
    listedShortcuts(on).flatMap(({ title, shortcuts }) =>
      [title, ...shortcuts.map(({ description }) => description)].filter((text) =>
        /journal/i.test(text),
      ),
    );
  expect(journal(true)).toEqual([
    "Add a note to your journal",
    "Journal note",
    "Open the journal until you leave it or press Esc",
  ]);
  expect(journal(false)).toEqual([]);
  expect(listedShortcuts(false)).toHaveLength(listedShortcuts(true).length - 1);
});

describe("nextCatalogModel", () => {
  const defaults = { provider: "codex" as const, model: "deep", effortLevel: "high" };
  const catalog: AgentCatalog = {
    provider: "codex",
    models: [
      {
        id: "deep",
        label: "Deep",
        isDefault: true,
        supportedEfforts: ["low", "high"],
        defaultEffort: "high",
      },
      {
        id: "fast",
        label: "Fast",
        isDefault: false,
        supportedEfforts: ["low"],
        defaultEffort: "low",
      },
      {
        id: "balanced",
        label: "Balanced",
        isDefault: false,
        supportedEfforts: ["high"],
        defaultEffort: "high",
      },
    ],
  };

  it("cycles in catalog order, wraps, and replaces unsupported effort with the model default", () => {
    const fast = nextCatalogModel(defaults, catalog)!;
    expect(fast).toEqual({ ...defaults, model: "fast", effortLevel: "low" });
    const balanced = nextCatalogModel(fast, catalog)!;
    expect(balanced.model).toBe("balanced");
    expect(nextCatalogModel(balanced, catalog)?.model).toBe("deep");
  });

  it("skips hidden models and preserves supported effort and provider preferences", () => {
    const saved = {
      ...defaults,
      providerDefaults: { claude: { model: "opus", effortLevel: "max" } },
    };
    expect(
      nextCatalogModel(saved, catalog, {
        disabledProviders: [],
        disabledModels: { codex: ["fast"] },
      }),
    ).toEqual({ ...saved, model: "balanced" });
  });

  it("advances from the effective CLI default and starts at the first model for unknown choices", () => {
    expect(nextCatalogModel({ ...defaults, model: null }, catalog)?.model).toBe("fast");
    expect(nextCatalogModel({ ...defaults, model: "old" }, catalog)?.model).toBe("deep");
  });

  it("cycles backward from the effective model, wrapping past hidden models", () => {
    const visibility = { disabledProviders: [], disabledModels: { codex: ["balanced"] } };
    expect(nextCatalogModel({ ...defaults, model: null }, catalog, visibility, -1)).toEqual({
      ...defaults,
      model: "fast",
      effortLevel: "low",
    });
    expect(nextCatalogModel({ ...defaults, model: "fast" }, catalog, visibility, -1)?.model).toBe(
      "deep",
    );
  });

  it("does nothing without visible reported models", () => {
    expect(nextCatalogModel(defaults, undefined)).toBeNull();
    expect(nextCatalogModel(defaults, { ...catalog, models: [] })).toBeNull();
    expect(
      nextCatalogModel(defaults, catalog, { disabledProviders: ["codex"], disabledModels: {} }),
    ).toBeNull();
    expect(
      nextCatalogModel(defaults, catalog, {
        disabledProviders: [],
        disabledModels: { codex: ["deep", "fast", "balanced"] },
      }),
    ).toBeNull();
  });
});

describe("isFocusInput", () => {
  class Element {
    isContentEditable = false;
    editable: boolean;
    constructor(editable: boolean) {
      this.editable = editable;
    }
    closest() {
      return this.editable ? this : null;
    }
  }
  const press = (init: object, editable = false) => {
    vi.stubGlobal("HTMLElement", Element);
    return isFocusInput({
      key: "i",
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target: new Element(editable),
      ...init,
    } as unknown as KeyboardEvent);
  };
  afterEach(() => vi.unstubAllGlobals());

  it("accepts a plain I outside text fields, even with Caps Lock", () => {
    expect(press({})).toBe(true);
    expect(press({ key: "I" })).toBe(true);
  });
  it("leaves typing, modified, and other keys alone", () => {
    expect(press({}, true)).toBe(false);
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { key: "j" },
    ])
      expect(press(init)).toBe(false);
  });
});

describe("pageStep", () => {
  const key = (init: KeyboardEventInit) =>
    ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;
  it("reads Cmd or Ctrl with Shift and a bracket by physical key", () => {
    expect(pageStep(key({ metaKey: true, shiftKey: true, code: "BracketLeft", key: "{" }))).toBe(
      -1,
    );
    expect(pageStep(key({ ctrlKey: true, shiftKey: true, code: "BracketRight", key: "}" }))).toBe(
      1,
    );
  });
  it("ignores brackets without Shift or with Alt", () => {
    expect(pageStep(key({ metaKey: true, code: "BracketRight" }))).toBeNull();
    expect(
      pageStep(key({ metaKey: true, shiftKey: true, altKey: true, code: "BracketRight" })),
    ).toBeNull();
    expect(pageStep(key({ shiftKey: true, code: "BracketRight" }))).toBeNull();
  });
});

describe("paneStep", () => {
  const key = (init: KeyboardEventInit) =>
    ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;
  it("reads Cmd or Ctrl with a bracket, but not with Shift", () => {
    expect(paneStep(key({ metaKey: true, code: "BracketLeft" }))).toBe(-1);
    expect(paneStep(key({ ctrlKey: true, code: "BracketRight" }))).toBe(1);
    expect(paneStep(key({ metaKey: true, shiftKey: true, code: "BracketRight" }))).toBeNull();
    expect(paneStep(key({ code: "BracketRight" }))).toBeNull();
  });
});

describe("pageNumber", () => {
  const key = (init: KeyboardEventInit) =>
    ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;
  it("reads Cmd or Ctrl with a digit by physical key", () => {
    expect(pageNumber(key({ metaKey: true, code: "Digit1", key: "1" }))).toBe(1);
    expect(pageNumber(key({ ctrlKey: true, code: "Digit9", key: "ç" }))).toBe(9);
  });
  it("ignores zero, plain digits, and Shift or Alt", () => {
    expect(pageNumber(key({ metaKey: true, code: "Digit0" }))).toBeNull();
    expect(pageNumber(key({ code: "Digit1" }))).toBeNull();
    expect(pageNumber(key({ metaKey: true, shiftKey: true, code: "Digit1" }))).toBeNull();
    expect(pageNumber(key({ metaKey: true, altKey: true, code: "Digit1" }))).toBeNull();
  });
});

describe("numberedPage", () => {
  const pages = ["board", "terminal", "notes"];
  it("counts in navbar order, with 9 as the last page", () => {
    expect(numberedPage(pages, 1)).toBe("board");
    expect(numberedPage(pages, 3)).toBe("notes");
    expect(numberedPage(pages, 4)).toBeUndefined();
    expect(numberedPage(pages, 9)).toBe("notes");
  });
});

describe("adjacentPage", () => {
  const pages = ["board", "terminal", "notes"];
  it("steps in navbar order and wraps at either end", () => {
    expect(adjacentPage(pages, "board", 1)).toBe("terminal");
    expect(adjacentPage(pages, "notes", 1)).toBe("board");
    expect(adjacentPage(pages, "board", -1)).toBe("notes");
    expect(adjacentPage(pages, "terminal", -1)).toBe("board");
  });
  it("stays put when the board is the only page", () => {
    expect(adjacentPage(["board"], "board", 1)).toBe("board");
  });
});

describe("nextProvider", () => {
  it("cycles Claude, Codex, Grok, Antigravity, and OpenCode in order", () => {
    const fromClaude = nextProvider({ provider: "claude", model: null, effortLevel: null });
    expect(fromClaude.provider).toBe("codex");
    expect(nextProvider(fromClaude).provider).toBe("grok");
    expect(nextProvider({ ...fromClaude, provider: "grok" }).provider).toBe("antigravity");
    expect(nextProvider({ ...fromClaude, provider: "antigravity" }).provider).toBe("opencode");
    expect(nextProvider({ ...fromClaude, provider: "opencode" }).provider).toBe("claude");
  });

  it("moves from a custom agent to the first included agent", () => {
    expect(nextProvider({ provider: "custom", model: null, effortLevel: null }).provider).toBe(
      "claude",
    );
  });

  it("cycles backward, wrapping past disabled agents", () => {
    const defaults = { provider: "claude" as const, model: null, effortLevel: null };
    const visibility = { disabledProviders: ["opencode" as const], disabledModels: {} };
    const previous = nextProvider(defaults, visibility, -1);
    expect(previous.provider).toBe("antigravity");
    expect(nextProvider(previous, visibility, -1).provider).toBe("grok");
    expect(nextProvider({ ...defaults, provider: "custom" }, visibility, -1).provider).toBe(
      "antigravity",
    );
  });

  it("uses CLI defaults until the next agent has saved choices", () => {
    expect(nextProvider({ provider: "codex", model: "gpt-5", effortLevel: "xhigh" })).toMatchObject(
      {
        provider: "grok",
        model: null,
        effortLevel: null,
      },
    );
    expect(nextProvider({ provider: "claude", model: "opus", effortLevel: "high" })).toMatchObject({
      provider: "codex",
      model: null,
      effortLevel: null,
    });
  });

  it("restores model and effort after cycling through all agents", () => {
    const defaults = { provider: "claude" as const, model: "opus", effortLevel: "high" };
    const codex = { ...nextProvider(defaults), model: "gpt-5", effortLevel: "xhigh" };
    const claude = nextProvider(nextProvider(nextProvider(nextProvider(codex))));
    expect(claude).toMatchObject(defaults);
    expect(nextProvider(claude)).toMatchObject({
      provider: "codex",
      model: "gpt-5",
      effortLevel: "xhigh",
    });
  });
});

describe("nextCatalogEffort", () => {
  const defaults = { provider: "codex" as const, model: "new-model", effortLevel: null };
  const model = { supportedEfforts: ["max", "low", "high"], defaultEffort: "low" };
  it("uses model-provided ordering and default", () => {
    expect(nextCatalogEffort(defaults, model)?.effortLevel).toBe("high");
    expect(nextCatalogEffort({ ...defaults, effortLevel: "high" }, model)?.effortLevel).toBe("max");
  });
  it("cycles backward in model-provided order and wraps", () => {
    expect(nextCatalogEffort(defaults, model, -1)?.effortLevel).toBe("max");
    expect(nextCatalogEffort({ ...defaults, effortLevel: "max" }, model, -1)?.effortLevel).toBe(
      "high",
    );
  });
  it("does not invent capabilities", () => {
    expect(nextCatalogEffort(defaults, undefined)).toBeNull();
    expect(nextCatalogEffort(defaults, { ...model, supportedEfforts: [] })).toBeNull();
  });
});

it("skips disabled providers and disabled remembered models when cycling agents", () => {
  const defaults = {
    provider: "codex" as const,
    model: "deep",
    effortLevel: "high",
    providerDefaults: { claude: { model: "opus", effortLevel: "max" } },
  };
  const visibility = {
    disabledProviders: ["grok" as const, "antigravity" as const, "opencode" as const],
    disabledModels: { claude: ["opus"] },
  };
  expect(nextProvider(defaults, visibility)).toMatchObject({
    provider: "claude",
    model: null,
    effortLevel: null,
  });
  expect(
    nextProvider(defaults, {
      disabledProviders: ["claude", "codex", "grok", "antigravity", "opencode"],
      disabledModels: {},
    }),
  ).toBe(defaults);
});
