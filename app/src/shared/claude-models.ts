const versioned = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:-(\d{1,3}))?(?:-\d{8})?(\[1m\])?$/;

const capitalized = (family: string) => family.charAt(0).toUpperCase() + family.slice(1);

/**
 * The alias and label for an exact Claude model ID, such as `claude-opus-5-5` → `opus`, "Opus 5.5".
 * Aliases and custom deployment IDs return null.
 */
export function claudeModelVersion(model: string): { alias: string; label: string } | null {
  const match = versioned.exec(model);
  if (!match) return null;
  const [, alias = "", major, minor, context] = match;
  return {
    alias,
    label: `${capitalized(alias)} ${major}${minor ? `.${minor}` : ""}${context ? " (1M)" : ""}`,
  };
}

/** Names that Claude points at its newest version, so they don't say which version ran. */
export function isClaudeAlias(model: string | null): boolean {
  return model === null || /^(cli-default|default|fable|opus|sonnet|haiku)$/.test(model);
}

/** An alias's name without a version, for work whose version was never recorded. */
export const claudeAliasName = (alias: string | null) => capitalized(alias ?? "opus");
