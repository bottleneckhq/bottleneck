import type { ComponentProps, ReactElement } from "react";
import type * as ReactModule from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { uuidv7, type Project } from "#schema";
import { PromptInput } from "./PromptInput";
import { epicCommand, toggleWorktreeCommand } from "./prompt-shortcuts";
import type { AgentVisibility } from "./agent-visibility";
import type * as VisibilityModule from "./agent-visibility";
import type { ComposerDraft } from "./composer-draft";

// Exercise the input's event handlers and successive renders without a DOM library.
// Browser layout and native focus behavior still require an Electron smoke check.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  visibility: { disabledProviders: [], disabledModels: {} } as AgentVisibility,
}));
vi.mock("./agent-visibility", async (importOriginal) => ({
  ...(await importOriginal<typeof VisibilityModule>()),
  useAgentVisibility: () => hooks.visibility,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useId: () => "prompt-test",
  useRef: () => ({ current: null }),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useState: (initial: unknown) => {
    const index = hooks.index++;
    if (!(index in hooks.slots)) hooks.slots[index] = initial;
    return [
      hooks.slots[index],
      (next: unknown) => {
        hooks.slots[index] = typeof next === "function" ? next(hooks.slots[index]) : next;
      },
    ];
  },
}));
vi.mock("./use-agent-catalog", () => ({
  useAgentCatalog: () => ({
    catalog: {
      provider: "codex",
      models: [
        {
          id: "test-model",
          label: "Test model",
          isDefault: true,
          supportedEfforts: ["low", "high"],
          defaultEffort: "high",
        },
      ],
    },
    loading: false,
    error: "",
  }),
}));

const record = { createdAt: 1, updatedAt: 1, deletedAt: null, deviceId: uuidv7() };
const projects: Project[] = ["Bottleneck", "Precon", "Prequal", "Other"].map((name) => ({
  ...record,
  id: uuidv7(),
  name,
  defaultBranch: "main",
}));
type Element = ReactElement<Record<string, unknown>>;
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}

function setup(body = "", props: Partial<ComponentProps<typeof PromptInput>> = {}) {
  let value: ComposerDraft = {
    body,
    projectId: projects[0]!.id,
    provider: "",
    model: "",
    effortLevel: "",
  };
  const onChange = vi.fn((next: ComposerDraft) => {
    value = next;
  });
  function render() {
    hooks.index = 0;
    return elements(
      PromptInput({
        value,
        onChange,
        projects,
        defaults: { provider: "codex", model: null, effortLevel: null },
        promptRef: { current: null },
        ...props,
      }),
    );
  }
  function input() {
    return render().find((element) => element.type === "textarea") as ReactElement<
      ComponentProps<"textarea">
    >;
  }
  function type(text: string) {
    const target = { value: text, selectionStart: text.length, selectionEnd: text.length };
    input().props.onChange!({ target, currentTarget: target } as Parameters<
      NonNullable<ComponentProps<"textarea">["onChange"]>
    >[0]);
  }
  function key(key: string, modifiers: { metaKey?: boolean; isComposing?: boolean } = {}) {
    const event = {
      key,
      metaKey: modifiers.metaKey ?? false,
      nativeEvent: { isComposing: modifiers.isComposing ?? false },
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    input().props.onKeyDown!(
      event as unknown as Parameters<NonNullable<ComponentProps<"textarea">["onKeyDown"]>>[0],
    );
    return event;
  }
  const options = () => render().filter((element) => element.props.role === "option");
  return { input, type, key, options, onChange, value: () => value };
}

beforeEach(() => {
  hooks.slots = [];
  hooks.index = 0;
  hooks.visibility = { disabledProviders: [], disabledModels: {} };
  vi.stubGlobal("requestAnimationFrame", vi.fn());
});

describe("Prompt autocomplete interactions", () => {
  it("lists matching projects as @pre is typed and applies ArrowDown then Enter", () => {
    const prompt = setup();
    for (const text of ["@", "@p", "@pr", "@pre"]) prompt.type(text);
    expect(prompt.options().map((option) => elements(option)[1]!.props.children)).toEqual([
      "Precon",
      "Prequal",
    ]);
    expect(prompt.options()[0]!.props["aria-selected"]).toBe(true);
    expect(prompt.key("ArrowDown").preventDefault).toHaveBeenCalled();
    expect(prompt.options()[1]!.props["aria-selected"]).toBe(true);
    expect(prompt.key("Enter").preventDefault).toHaveBeenCalled();
    expect(prompt.value()).toMatchObject({ projectId: projects[2]!.id, body: "" });
    expect(prompt.onChange).toHaveBeenLastCalledWith(prompt.value());
    expect(prompt.options()).toHaveLength(0);
  });

  it("opens suggestions when focusing a restored @pre prompt", () => {
    const prompt = setup("@pre");
    const target = { value: "@pre", selectionStart: 4, selectionEnd: 4 };
    prompt.input().props.onFocus!({ currentTarget: target } as unknown as Parameters<
      NonNullable<ComponentProps<"textarea">["onFocus"]>
    >[0]);
    expect(prompt.options()).toHaveLength(2);
  });

  it.each([true, false])("toggles a worktree from %s with Enter", (enabled) => {
    const prompt = setup("", { rules: { commands: [toggleWorktreeCommand(enabled)] } });
    for (const text of ["/", "/w", "/wo", "/wor"]) prompt.type(`Fix the bug\n${text}`);
    const [option] = prompt.options();
    expect(option!.props["aria-selected"]).toBe(true);
    expect(
      elements(option!)
        .slice(1)
        .map((item) => item.props.children),
    ).toEqual(["/worktree", enabled ? "Turn off worktree" : "Turn on worktree"]);
    const enter = prompt.key("Enter");
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(enter.stopPropagation).toHaveBeenCalled();
    expect(prompt.value()).toMatchObject({
      body: "Fix the bug\n",
      worktree: { projectId: projects[0]!.id, enabled: !enabled },
    });
    expect(prompt.options()).toHaveLength(0);
  });

  it("removes /epic from the prompt before opening the epic picker", () => {
    const open = vi.fn();
    const frame = vi.fn();
    vi.stubGlobal("requestAnimationFrame", frame);
    const prompt = setup("", { rules: { commands: [epicCommand(open)] } });
    prompt.type("Fix the bug /ep");
    prompt.key("Enter");
    expect(prompt.value().body).toBe("Fix the bug ");
    expect(open).not.toHaveBeenCalled();
    frame.mock.calls[0]![0]();
    expect(open).toHaveBeenCalledOnce();
  });

  it("keeps unrecognized commands, paths, and URLs as prompt text", () => {
    const prompt = setup("", { rules: { commands: [toggleWorktreeCommand(false)] } });
    for (const text of [
      "/other",
      "src/worktree",
      "/worktree/src",
      "https://example.com/worktree",
    ]) {
      prompt.type(text);
      expect(prompt.options()).toHaveLength(0);
      expect(prompt.key("Enter").preventDefault).not.toHaveBeenCalled();
      expect(prompt.value().body).toBe(text);
    }
  });

  it("offers no worktree command when the project cannot use worktrees", () => {
    const prompt = setup("", { rules: { commands: [] } });
    prompt.type("/wor");
    expect(prompt.options()).toHaveLength(0);
    expect(prompt.key("Enter").preventDefault).not.toHaveBeenCalled();
    expect(prompt.value().body).toBe("/wor");
  });

  it("wraps upward, accepts Tab, and dismisses Escape without changing text", () => {
    const prompt = setup();
    prompt.type("@pre");
    prompt.key("ArrowUp");
    prompt.key("Tab");
    expect(prompt.value().projectId).toBe(projects[2]!.id);
    prompt.type("@pre");
    const escape = prompt.key("Escape");
    expect(escape.preventDefault).toHaveBeenCalled();
    expect(escape.stopPropagation).toHaveBeenCalled();
    expect(prompt.options()).toHaveLength(0);
    expect(prompt.value().body).toBe("@pre");
  });

  it("leaves Command+Enter and composing Enter for their existing handlers", () => {
    const prompt = setup();
    prompt.type("@pre");
    expect(prompt.key("Enter", { metaKey: true }).preventDefault).not.toHaveBeenCalled();
    expect(prompt.key("Enter", { isComposing: true }).preventDefault).not.toHaveBeenCalled();
    expect(prompt.value().body).toBe("@pre");
  });

  it.each(["draft", "edit", "reply"])("supports @pre and selection in the %s input", (label) => {
    const prompt = setup("", {
      label: false,
      ariaLabel: label,
      rows: 2,
      showHelp: false,
      required: false,
    });
    prompt.type("@pre");
    expect(prompt.input().props["aria-label"]).toBe(label);
    expect(prompt.options()).toHaveLength(2);
    prompt.key("ArrowDown");
    const enter = prompt.key("Enter");
    expect(enter.stopPropagation).toHaveBeenCalled();
    expect(prompt.value()).toMatchObject({ projectId: projects[2]!.id, body: "" });
  });

  it("shows locked projects without consuming the token or changing settings", () => {
    const prompt = setup("", { rules: { projectLocked: "Project is fixed once work starts." } });
    prompt.type("@pre");
    expect(prompt.options().every((option) => option.props.disabled)).toBe(true);
    expect(prompt.key("Enter").preventDefault).not.toHaveBeenCalled();
    expect(prompt.value().body).toBe("@pre");
    expect(prompt.value().projectId).toBe(projects[0]!.id);
  });

  it("passes modified Enter to the reply's send handler", () => {
    const onKeyDown = vi.fn();
    const prompt = setup("", { onKeyDown });
    prompt.type("@pre");
    prompt.key("Enter", { metaKey: true });
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(prompt.value().body).toBe("@pre");
  });

  it("applies #effort from an existing task reply while agent and model are locked", () => {
    const prompt = setup("", {
      label: false,
      rules: { modelLocked: "Fixed after work starts.", inheritDefaults: false },
    });
    prompt.type("Please retry #effort");
    expect(prompt.options()).toHaveLength(2);
    prompt.key("ArrowDown");
    prompt.key("Enter");
    expect(prompt.value()).toMatchObject({
      body: "Please retry ",
      effortLevel: "high",
      provider: "",
      model: "",
    });
  });

  it("selects a model from a draft prompt and changes only the intended fields", () => {
    const prompt = setup();
    prompt.type("Fix the bug #model");
    prompt.key("Enter");
    expect(prompt.value()).toMatchObject({
      body: "Fix the bug ",
      provider: "codex",
      model: "test-model",
      effortLevel: "high",
    });
  });
});

it("removes disabled providers and models from live # autocomplete", () => {
  hooks.visibility = { disabledProviders: ["grok"], disabledModels: { codex: ["test-model"] } };
  const prompt = setup();
  prompt.type("#agent");
  expect(prompt.options().map((option) => elements(option)[1]!.props.children)).not.toContain(
    "Grok",
  );
  prompt.type("#model");
  expect(prompt.options()).toHaveLength(0);
});
