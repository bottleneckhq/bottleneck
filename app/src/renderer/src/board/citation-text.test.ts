import { expect, it } from "vitest";

import { citationText, type CitedNode } from "./citation-text";

const text = (value: string): CitedNode => ({
  nodeType: 3,
  nodeName: "#text",
  textContent: value,
  childNodes: [],
});

function element(
  nodeName: string,
  children: (CitedNode | string)[],
  attributes: Record<string, string> = {},
): CitedNode {
  const childNodes = children.map((child) => (typeof child === "string" ? text(child) : child));
  return {
    nodeType: 1,
    nodeName,
    childNodes,
    textContent: childNodes.map((child) => child.textContent).join(""),
    getAttribute: (name) => attributes[name] ?? null,
  };
}

const reference = "bottleneck-task#01900000-0000-7000-8000-000000000001";

it("keeps the targets of references and links that their labels hide", () => {
  const paragraph = element("P", [
    "See ",
    element("BUTTON", ["Task 100001"], { "data-reference": reference }),
    ", ",
    element("BUTTON", ["the fix"], { "data-reference": reference, "data-reference-label": "" }),
    " and ",
    element("A", ["the docs"], { href: "https://example.com" }),
    " with ",
    element("CODE", ["pnpm test"]),
    ".",
  ]);
  expect(citationText(paragraph)).toBe(
    `See ${reference}, [the fix](${reference}) and [the docs](https://example.com) with \`pnpm test\`.`,
  );
});

it("keeps blocks on separate lines", () => {
  const body = element("DIV", [
    element("P", ["Steps:"]),
    element("UL", [element("LI", ["One"]), element("LI", ["Two"])]),
    element("PRE", [element("CODE", ["run\n"])]),
  ]);
  expect(citationText(body)).toBe("Steps:\n\n- One\n- Two\n\n```\nrun\n```");
});

it("numbers ordered items and ignores the newlines between items", () => {
  const list = element("OL", ["\n", element("LI", ["One"]), "\n", element("LI", ["Two"])], {
    start: "3",
  });
  expect(citationText(list)).toBe("3. One\n4. Two");
});
