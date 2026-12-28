import { describe, expect, test } from "vitest";

import {
  findReferences,
  formatEpicReference,
  formatTaskReference,
  parseReference,
} from "./task-references.js";

const id = "01946e85-0c00-7b12-9abc-0123456789ab";

describe.each([
  { kind: "task", reference: formatTaskReference(id) },
  { kind: "epic", reference: formatEpicReference(id) },
])("$kind references", ({ kind, reference }) => {
  test("are recognized on their own and in text, which is preserved", () => {
    expect(reference).toBe(`bottleneck-${kind}#${id}`);
    const upper = reference.toUpperCase();
    const message = `See (${reference}) and ${upper}.`;
    expect(findReferences(message)).toEqual([
      { kind, text: reference, id, index: message.indexOf(reference) },
      { kind, text: upper, id, index: message.indexOf(upper) },
    ]);
    expect(parseReference(upper)).toEqual({ kind, id });
  });

  test("ignore bare UUIDs, malformed references, and references embedded in other tokens", () => {
    const invalid = [
      id,
      `${kind}#${id}`,
      reference.replace("-7b12-", "-4b12-"),
      reference.replace("-9abc-", "-7abc-"),
      `${reference}c`,
      `other-${reference}`,
      `https://example.com/${reference}`,
      reference.replace(kind, "project"),
    ];
    for (const text of invalid) {
      expect(findReferences(text)).toEqual([]);
      expect(parseReference(text)).toBeUndefined();
    }
  });
});
