import { expect, test } from "vitest";

import { renderMarkdown } from "./markdown.js";

test("renders Markdown with GitHub extensions", () => {
  const html = renderMarkdown(
    "# Plan\n\n**bold** and ~~old~~\nnext line\n\n- [x] done\n\n| a |\n| - |\n| b |",
  );
  expect(html).toContain("<h1>Plan</h1>");
  expect(html).toContain("<strong>bold</strong> and <del>old</del><br>next line");
  expect(html).toMatch(/<input[^>]*checked/);
  expect(html).toContain("<td>b</td>");
});

test("shows raw HTML as text", () => {
  const html = renderMarkdown(
    "<style>body { display: none }</style>\n\nhi <img src=x onerror=a()>",
  );
  expect(html).not.toMatch(/<(style|img)/);
  expect(html).toContain("&lt;style&gt;");
  expect(html).toContain("&lt;img src=x onerror=a()&gt;");
});

test("links and images can't navigate or load anything", () => {
  const html = renderMarkdown(
    '[**site**](https://example.com/?a="b) ![a "cat"](https://example.com/cat.png)',
  );
  expect(html).toContain(
    '<span class="link" title="https://example.com/?a=&quot;b"><strong>site</strong></span>',
  );
  expect(html).toContain('<span class="image">[Image: a &quot;cat&quot;]</span>');
  expect(html).not.toMatch(/href=|src=/);
});
