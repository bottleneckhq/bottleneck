/** The parts of a DOM node that are read, so this can be tested without a DOM. */
export interface CitedNode {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<CitedNode>;
  getAttribute?: (name: string) => string | null;
}

const containers = new Set("UL OL TABLE THEAD TBODY TR".split(" "));
const blocks = new Set("P DIV PRE UL OL LI TABLE TR BLOCKQUOTE DETAILS HR".split(" "));

/**
 * A selection of a rendered response as Markdown. Links and task references keep their targets,
 * which their labels on screen don't show.
 */
export function citationText(node: CitedNode): string {
  return write(node)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function write(node: CitedNode): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  const name = node.nodeName.toUpperCase();
  const attribute = (key: string) => node.getAttribute?.(key) ?? null;
  const reference = attribute("data-reference");
  if (reference !== null)
    return attribute("data-reference-label") === null
      ? reference
      : `[${node.textContent}](${reference})`;
  // The newlines between list items and table rows in the source would read as blank lines.
  const children = Array.from(node.childNodes).filter(
    (child) => !(containers.has(name) && child.nodeType === 3 && !child.textContent?.trim()),
  );
  const inner = () => children.map(write).join("");
  if (name === "BR") return "\n";
  if (name === "A") {
    const href = attribute("href");
    const label = inner();
    return !href || href === label ? label : `[${label}](${href})`;
  }
  if (name === "PRE") return `\n\`\`\`\n${node.textContent?.replace(/\n$/, "")}\n\`\`\`\n`;
  if (name === "CODE") {
    const text = inner();
    // A reference in code is still a link without the backticks.
    return text.startsWith("bottleneck-") ? text : `\`${text}\``;
  }
  if (name === "OL") {
    const start = Number(attribute("start") ?? 1);
    const items = children.map((child, index) =>
      write(child).replace(/^\n- /, `\n${start + index}. `),
    );
    return `\n${items.join("")}\n`;
  }
  if (name === "LI") return `\n- ${inner().trim()}`;
  if (name === "TD" || name === "TH") return `${inner()} | `;
  return blocks.has(name) ? `\n${inner()}\n` : inner();
}

/** What is selected within a response. */
export function selectedText(range: Range, response: Element): string {
  const whole = range.cloneRange();
  const link = (node: Node) => {
    const element = node instanceof Element ? node : node.parentElement;
    const found = element?.closest("[data-reference], a[href]");
    return found && response.contains(found) ? found : null;
  };
  // Part of a link cites all of it.
  const first = link(range.startContainer);
  if (first) whole.setStartBefore(first);
  const last = link(range.endContainer);
  if (last) whole.setEndAfter(last);
  const common = whole.commonAncestorContainer;
  const element = common instanceof Element ? common : common.parentElement;
  const text = citationText(whole.cloneContents());
  return element?.closest("pre") ? `\`\`\`\n${text}\n\`\`\`` : text;
}
