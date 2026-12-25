import { Marked } from "marked";

const entities: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escape(text: string) {
  return text.replace(/[&<>"']/g, (character) => entities[character]!);
}

/**
 * Notes can hold pasted text, so raw HTML shows as typed. A mod frame can't open links or
 * load images, so links show their address on hover and images show their description.
 */
const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: ({ text }) => escape(text),
    link({ href, tokens }) {
      return `<span class="link" title="${escape(href)}">${this.parser.parseInline(tokens)}</span>`;
    },
    image: ({ text }) => `<span class="image">[Image: ${escape(text || "untitled")}]</span>`,
  },
});

export function renderMarkdown(text: string): string {
  return marked.parse(text, { async: false });
}
