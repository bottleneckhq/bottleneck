import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { uuidv7 } from "#schema";

import { ReferenceLink, referenceLabel } from "./TaskReferences";

// Copying a selection reads these attributes; the copy itself needs a browser.
test("a reference link carries the reference to copy in place of its label", () => {
  const reference = { kind: "epic", id: uuidv7() } as const;
  const open = () => {};
  const generated = renderToStaticMarkup(createElement(ReferenceLink, { reference, open }));
  expect(generated).toContain(`data-reference="bottleneck-epic#${reference.id}"`);
  expect(generated).toContain(`>${referenceLabel(reference)}</button>`);
  expect(generated).not.toContain("data-reference-label");

  const custom = renderToStaticMarkup(
    createElement(ReferenceLink, { reference, open }, "the billing epic"),
  );
  expect(custom).toContain(`data-reference="bottleneck-epic#${reference.id}"`);
  expect(custom).toContain("data-reference-label");
});
