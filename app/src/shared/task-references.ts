export type ReferenceKind = "task" | "epic";
export type Reference = { kind: ReferenceKind; id: string };

const pattern =
  "bottleneck-(task|epic)#([0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})";
const wholeText = new RegExp(`^${pattern}$`, "i");
const inText = new RegExp(
  String.raw`(?<![\p{L}\p{N}_./#:@%&=+-])${pattern}(?![\p{L}\p{N}_/#@%+-])`,
  "giu",
);

const fromMatch = (match: RegExpExecArray): Reference => ({
  kind: match[1]!.toLowerCase() as ReferenceKind,
  id: match[2]!.toLowerCase(),
});

export function formatReference({ kind, id }: Reference): string {
  return `bottleneck-${kind}#${id}`;
}

export function formatTaskReference(id: string): string {
  return formatReference({ kind: "task", id });
}

export function formatEpicReference(id: string): string {
  return formatReference({ kind: "epic", id });
}

/** Reads text that is only a reference to a task or epic. */
export function parseReference(text: string): Reference | undefined {
  const match = wholeText.exec(text);
  return match ? fromMatch(match) : undefined;
}

/** Finds every reference to a task or epic within text. */
export function findReferences(text: string) {
  return Array.from(text.matchAll(inText), (match) => ({
    ...fromMatch(match),
    text: match[0],
    index: match.index,
  }));
}
