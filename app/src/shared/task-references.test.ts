import { expect, test } from "vitest";

import { formatTaskReference, parseTaskReference, taskReferences } from "./task-references.js";

const id = "01946e85-0c00-7b12-9abc-0123456789ab";
const reference = formatTaskReference(id);

test("recognizes standalone Bottleneck references and preserves their text", () => {
  expect(reference).toBe(`bottleneck-task#${id}`);
  const message = `See (${reference}) and ${reference.toUpperCase()}.`;
  expect(taskReferences(message)).toEqual([
    { text: reference, id, index: message.indexOf(reference) },
    { text: reference.toUpperCase(), id, index: message.indexOf(reference.toUpperCase()) },
  ]);
  expect(parseTaskReference(reference.toUpperCase())).toBe(id);
});

test("ignores bare UUIDs, malformed references, and references embedded in other tokens", () => {
  const invalid = [
    id,
    `task#${id}`,
    reference.replace("-7b12-", "-4b12-"),
    reference.replace("-9abc-", "-7abc-"),
    `${reference}c`,
    `other-${reference}`,
    `https://example.com/${reference}`,
  ];
  for (const text of invalid) {
    expect(taskReferences(text)).toEqual([]);
    expect(parseTaskReference(text)).toBeUndefined();
  }
});
