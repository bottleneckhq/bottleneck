import { Fragment, useContext, type CSSProperties, type ReactNode } from "react";

import { parseReference } from "../../../shared/task-references";
import styles from "../App.module.css";
import { MenuLink } from "./LinkMenu";
import { linkKind, type OpenFileLink } from "./links";
import { markdownToHtml, taskCheckbox } from "./task-list";
import { linkReferences, ReferenceLink } from "./TaskReferences";
import { ReferenceNavigation, type OpenReference } from "./open-reference";

// Parsed bodies keyed by source text, so polling re-renders don't re-parse the feed.
const cacheLimit = 500;
const cache = new Map<string, HTMLElement>();

/**
 * Renders agent Markdown safely. Marked handles CommonMark and
 * GitHub extensions such as tables, task lists, and strikethrough. Its HTML is parsed
 * into an inert document, then rebuilt from an explicit React allow-list; agent HTML
 * is never injected into the app.
 */
export function Markdown({
  text,
  onOpenFile,
  onToggleTask,
}: {
  text: string;
  /** Opens a file link. Without it, file links stay inert. */
  onOpenFile?: OpenFileLink;
  /** Toggles the task list checkbox at `index` in `text`. Without it, checkboxes are read-only. */
  onToggleTask?: ((index: number) => void) | undefined;
}) {
  const openReference = useContext(ReferenceNavigation);
  return (
    <>
      {renderChildren(parse(text), "md", {
        openFile: onOpenFile,
        openReference,
        toggleTask: onToggleTask,
      })}
    </>
  );
}

type MarkdownActions = {
  openFile: OpenFileLink | undefined;
  openReference: OpenReference | undefined;
  toggleTask: ((index: number) => void) | undefined;
};

function parse(text: string): HTMLElement {
  const cached = cache.get(text);
  if (cached) return cached;
  const html = markdownToHtml(text);
  const body = new DOMParser().parseFromString(html, "text/html").body;
  if (cache.size >= cacheLimit) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(text, body);
  return body;
}

const tableStructure = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

function renderChildren(element: ParentNode, key: string, actions: MarkdownActions): ReactNode[] {
  return Array.from(element.childNodes, (node, index) =>
    renderNode(node, `${key}-${index}`, actions),
  );
}

function renderNode(node: ChildNode, key: string, actions: MarkdownActions): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    // React rejects text directly inside table structure, and Marked's is only newlines.
    if (!text.trim() && tableStructure.has(node.parentNode?.nodeName.toLowerCase() ?? ""))
      return null;
    return <Fragment key={key}>{linkReferences(text, actions.openReference)}</Fragment>;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return null;

  const element = node as HTMLElement;
  const tag = element.tagName.toLowerCase();
  const { openReference, openFile } = actions;
  const children = renderChildren(
    element,
    key,
    tag === "a" || tag === "pre" || tag === "code"
      ? { ...actions, openReference: undefined }
      : actions,
  );
  switch (tag) {
    case "p":
      return <p key={key}>{children}</p>;
    case "br":
      return <br key={key} />;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      // Not real headings, which would add every response to the page outline.
      return (
        <div
          key={key}
          className={`${styles.mdHeading} ${tag === "h1" || tag === "h2" ? styles.mdHeadingLarge : ""}`}
        >
          {children}
        </div>
      );
    case "strong":
      return <strong key={key}>{children}</strong>;
    case "em":
      return <em key={key}>{children}</em>;
    case "del":
      return <del key={key}>{children}</del>;
    case "ul":
      return <ul key={key}>{children}</ul>;
    case "ol": {
      const start = Number(element.getAttribute("start") ?? Number.NaN);
      return (
        <ol key={key} start={Number.isFinite(start) ? start : undefined}>
          {children}
        </ol>
      );
    }
    case "li": {
      const task = element.querySelector(
        ':scope > input[type="checkbox"], :scope > p:first-child > input[type="checkbox"]',
      );
      return (
        <li key={key} className={task ? styles.mdTaskItem : undefined}>
          {children}
        </li>
      );
    }
    case "input": {
      if (element.getAttribute("type") !== "checkbox") return null;
      const checked = element.hasAttribute("checked");
      const { toggleTask } = actions;
      if (!toggleTask || !element.hasAttribute(taskCheckbox))
        return <input key={key} type="checkbox" checked={checked} readOnly disabled />;
      const checkboxes = element.ownerDocument.querySelectorAll(`[${taskCheckbox}]`);
      const index = Array.from(checkboxes).indexOf(element);
      return (
        <input
          key={key}
          type="checkbox"
          // A nested list starts on a new line, so this is the item's own text.
          aria-label={element.parentElement?.textContent.trim().split("\n")[0]}
          checked={checked}
          onChange={() => toggleTask(index)}
        />
      );
    }
    case "code": {
      const reference = openReference && parseReference(element.textContent);
      return (
        <code key={key}>
          {reference && openReference ? (
            <ReferenceLink reference={reference} open={openReference} />
          ) : (
            children
          )}
        </code>
      );
    }
    case "pre":
      return (
        <pre key={key} className={styles.mdCode}>
          {children}
        </pre>
      );
    case "blockquote":
      return <blockquote key={key}>{children}</blockquote>;
    case "hr":
      return <hr key={key} />;
    case "table":
      return (
        <div key={key} className={styles.mdTable}>
          <table>{children}</table>
        </div>
      );
    case "thead":
      return <thead key={key}>{children}</thead>;
    case "tbody":
      return <tbody key={key}>{children}</tbody>;
    case "tr":
      return <tr key={key}>{children}</tr>;
    case "th":
    case "td": {
      const align = element.getAttribute("align");
      const style: CSSProperties | undefined =
        align === "center" || align === "right" ? { textAlign: align } : undefined;
      return tag === "th" ? (
        <th key={key} style={style}>
          {children}
        </th>
      ) : (
        <td key={key} style={style}>
          {children}
        </td>
      );
    }
    case "a": {
      const href = element.getAttribute("href") ?? "";
      const title = element.getAttribute("title") ?? href;
      const reference = parseReference(href);
      if (reference && openReference) {
        const label = element.textContent.trim();
        return (
          <ReferenceLink key={key} reference={reference} open={openReference}>
            {label && !parseReference(label) ? children : undefined}
          </ReferenceLink>
        );
      }
      const kind = reference ? null : linkKind(href);
      // Main routes web and file links through their respective handlers.
      if (kind === "web")
        return (
          <MenuLink key={key} href={href} title={title} target="_blank" rel="noreferrer">
            {children}
          </MenuLink>
        );
      return kind === "file" && openFile ? (
        <MenuLink key={key} href={href} title={title} openFile={openFile}>
          {children}
        </MenuLink>
      ) : (
        <span key={key} className={styles.mdInertLink} title={href}>
          {children}
        </span>
      );
    }
    case "img":
      return (
        <span key={key} className={styles.mdImage}>
          [Image: {element.getAttribute("alt") || "attachment"}]
        </span>
      );
    default:
      // Unknown and raw HTML tags are dropped; their text goes through the same allow-list.
      return <Fragment key={key}>{children}</Fragment>;
  }
}
