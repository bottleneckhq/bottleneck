import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { TagFields } from "./TaskTags";

it("renders the open entry field before the chips with more than 20 tags", () => {
  const tags = Array.from({ length: 25 }, (_, index) => `Ticket ${index + 1}`);
  const html = renderToStaticMarkup(
    createElement(TagFields, {
      tags,
      disabled: false,
      adding: true,
      onClose: vi.fn(),
      onChange: vi.fn(),
    }),
  );
  expect(html).toContain('aria-label="New tag"');
  expect(html.indexOf('aria-label="New tag"')).toBeLessThan(
    html.indexOf('aria-label="Remove tag Ticket 1"'),
  );
  expect(html).toContain('aria-label="Remove tag Ticket 25"');
});
