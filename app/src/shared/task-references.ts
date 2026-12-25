const prefix = "bottleneck-task#";
const idPattern = "[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const referencePattern = new RegExp(`^${prefix}(${idPattern})$`, "i");
const referencesInText = new RegExp(
  String.raw`(?<![\p{L}\p{N}_./#:@%&=+-])${prefix}(${idPattern})(?![\p{L}\p{N}_/#@%+-])`,
  "giu",
);

export function formatTaskReference(id: string): string {
  return prefix + id;
}

export function parseTaskReference(text: string): string | undefined {
  return referencePattern.exec(text)?.[1]?.toLowerCase();
}

export function taskReferences(text: string) {
  return Array.from(text.matchAll(referencesInText), (match) => ({
    text: match[0],
    id: match[1]!.toLowerCase(),
    index: match.index,
  }));
}
