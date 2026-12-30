import {
  useEffect,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type RefObject,
  type KeyboardEventHandler,
} from "react";
import type { AgentProvider, Project } from "#schema";

import { providerVisible, useAgentVisibility } from "./agent-visibility";
import styles from "../App.module.css";
import { cachedCatalog, loadCatalog } from "./agent-catalog";
import type { ComposerDraft } from "./composer-draft";
import type { AgentDefaults } from "./preferences";
import {
  applyPromptOption,
  promptOptions,
  promptQuery,
  type PromptCatalogs,
  type PromptOption,
  type PromptQuery,
  type PromptRules,
} from "./prompt-shortcuts";
import { useAgentCatalog } from "./use-agent-catalog";
import { shortcutAnchor, suggestionPlacement } from "./prompt-position";

const suggestionLabels = {
  "@": "Projects",
  "#": "Agent, model, and effort",
  "/": "Prompt commands",
};

export function PromptInput({
  value,
  onChange,
  projects,
  defaults,
  promptRef,
  id,
  label = "Prompt",
  ariaLabel,
  disabled = false,
  rows = 8,
  required = true,
  autoFocus = false,
  placeholder = "Describe the work. Use @ for a project or # for agent, model, and effort.",
  inputClassName,
  showHelp = true,
  rules = {},
  onKeyDown,
}: {
  value: ComposerDraft;
  onChange: (next: ComposerDraft) => void;
  projects: Project[];
  defaults: AgentDefaults;
  promptRef?: RefObject<HTMLTextAreaElement | null>;
  id?: string;
  label?: string | false;
  ariaLabel?: string;
  disabled?: boolean;
  rows?: number;
  required?: boolean;
  autoFocus?: boolean;
  placeholder?: string;
  inputClassName?: string | undefined;
  showHelp?: boolean;
  rules?: PromptRules;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
}) {
  const visibility = useAgentVisibility();
  const listId = useId();
  const helpId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const localRef = useRef<HTMLTextAreaElement>(null);
  const inputRef = promptRef ?? localRef;
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const [query, setQuery] = useState<PromptQuery | null>(null);
  const [highlight, setHighlight] = useState(0);
  const [otherCatalogs, setOtherCatalogs] = useState<PromptCatalogs>({});
  const provider = (value.provider || defaults.provider) as AgentProvider;
  const discovery = useAgentCatalog(provider);
  const hashOpen = query?.trigger === "#";
  const codexVisible = providerVisible(visibility, "codex");
  const claudeVisible = providerVisible(visibility, "claude");

  // Discover other supported agents only when needed for cross-agent model picks.
  useEffect(() => {
    if (!hashOpen) return;
    let active = true;
    for (const agent of ["codex", "claude"] as const) {
      if (agent === provider || !(agent === "codex" ? codexVisible : claudeVisible)) continue;
      const cached = cachedCatalog(agent);
      if (cached) setOtherCatalogs((current) => ({ ...current, [agent]: cached }));
      void loadCatalog(agent).then(
        (catalog) => {
          if (active) setOtherCatalogs((current) => ({ ...current, [agent]: catalog }));
        },
        () => {}, // Agent choices and previously discovered models remain usable offline.
      );
    }
    return () => {
      active = false;
    };
  }, [hashOpen, provider, codexVisible, claudeVisible]);

  const catalogs = { ...otherCatalogs, [provider]: discovery.catalog };
  const options = query
    ? promptOptions(query, projects, value, defaults, catalogs, rules, visibility)
    : [];
  const highlightedIndex = Math.min(highlight, Math.max(0, options.length - 1));
  const firstEnabled = options.findIndex((option) => !option.disabledReason);
  const selectedIndex =
    options[highlightedIndex]?.disabledReason && firstEnabled >= 0
      ? firstEnabled
      : highlightedIndex;
  const open = !disabled && options.length > 0;

  useLayoutEffect(() => {
    const input = inputRef.current;
    const menu = listRef.current;
    if (!open || !query || !input || !menu) return;
    const view = input.ownerDocument.defaultView!;
    const reposition = () => {
      const anchor = shortcutAnchor(input, query.start, query.end);
      const rect = input.getBoundingClientRect();
      if (
        anchor.bottom < Math.max(0, rect.top) ||
        anchor.top > Math.min(view.innerHeight, rect.bottom)
      ) {
        if (menu.matches(":popover-open")) menu.hidePopover();
        return;
      }
      menu.style.visibility = "hidden";
      menu.style.width = `${Math.min(360, Math.max(180, input.clientWidth), view.innerWidth - 16)}px`;
      menu.style.maxHeight = "230px";
      if (!menu.matches(":popover-open")) menu.showPopover();
      const placement = suggestionPlacement(
        anchor,
        { width: view.innerWidth, height: view.innerHeight },
        { width: menu.offsetWidth, height: menu.scrollHeight + 2 },
      );
      Object.assign(menu.style, {
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        width: `${placement.width}px`,
        maxHeight: `${placement.maxHeight}px`,
        visibility: "visible",
      });
      menu.dataset.position = placement.side;
    };
    const onScroll = (event: Event) => {
      // Scrolling suggestions must not scroll or re-anchor the original textarea.
      if (event.target instanceof Node && menu.contains(event.target)) return;
      reposition();
    };
    reposition();
    view.addEventListener("scroll", onScroll, true);
    view.addEventListener("resize", reposition);
    const observer = new ResizeObserver(reposition);
    observer.observe(input);
    return () => {
      view.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("resize", reposition);
      observer.disconnect();
      if (menu.matches(":popover-open")) menu.hidePopover();
    };
  }, [open, query, value.body, options.length, inputRef]);

  useLayoutEffect(() => {
    const menu = listRef.current;
    const item = menu?.children[selectedIndex] as HTMLElement | undefined;
    if (!open || !menu || !item) return;
    if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  }, [open, selectedIndex]);

  function updateQuery(input: HTMLTextAreaElement) {
    setQuery(
      promptQuery(
        input.value,
        input.selectionStart,
        input.selectionEnd,
        rules.commands !== undefined,
      ),
    );
    setHighlight(0);
  }

  function select(option: PromptOption) {
    if (!query || option.disabledReason || disabled) return;
    onChange(applyPromptOption(value, query, option, defaults, catalogs));
    setQuery(null);
    const caret = (option.kind === "command" ? option.command.caret : undefined) ?? query.start;
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(caret, caret);
      if (option.kind === "command") option.command.open?.();
    });
  }

  return (
    <div className={styles.promptInput} data-prompt-shortcuts-open={open || undefined}>
      {label !== false && <label htmlFor={inputId}>{label}</label>}
      <textarea
        ref={inputRef}
        id={inputId}
        name="body"
        className={inputClassName}
        aria-label={ariaLabel}
        disabled={disabled}
        autoFocus={autoFocus}
        required={required}
        rows={rows}
        value={value.body}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${selectedIndex}` : undefined}
        aria-describedby={showHelp ? helpId : undefined}
        onChange={(event) => {
          onChange({ ...value, body: event.target.value });
          updateQuery(event.currentTarget);
        }}
        onFocus={(event) => updateQuery(event.currentTarget)}
        onClick={(event) => updateQuery(event.currentTarget)}
        onKeyUp={(event) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            updateQuery(event.currentTarget);
          }
        }}
        onBlur={() => setQuery(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) {
            onKeyDown?.(event);
            return;
          }
          if (event.key === "Escape" && query) {
            event.preventDefault();
            event.stopPropagation();
            setQuery(null);
            return;
          }
          if (!open) {
            onKeyDown?.(event);
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const step = event.key === "ArrowDown" ? 1 : -1;
            let next = selectedIndex;
            for (let count = 0; count < options.length; count++) {
              next = (next + step + options.length) % options.length;
              if (!options[next]?.disabledReason) break;
            }
            setHighlight(next);
          } else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
            if (options[selectedIndex]?.disabledReason) return;
            event.preventDefault();
            event.stopPropagation();
            select(options[selectedIndex]!);
          } else onKeyDown?.(event);
        }}
        placeholder={placeholder}
      />
      {open && query && (
        <div
          id={listId}
          ref={listRef}
          role="listbox"
          aria-label={suggestionLabels[query.trigger]}
          className={styles.promptSuggestions}
          popover="manual"
        >
          {options.map((option, index) => (
            <button
              type="button"
              role="option"
              id={`${listId}-${index}`}
              key={option.id}
              tabIndex={-1}
              disabled={Boolean(option.disabledReason)}
              aria-selected={index === selectedIndex}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlight(index)}
              onClick={() => select(option)}
            >
              <span>{option.label}</span>
              <span className={styles.help}>{option.disabledReason ?? option.detail}</span>
            </button>
          ))}
        </div>
      )}
      {showHelp && (
        <p id={helpId} className={styles.help}>
          @ project · # agent, model, or effort
          {rules.commands?.length ? " · / commands" : ""} · Enter or Tab to apply
        </p>
      )}
    </div>
  );
}
