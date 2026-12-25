import type { Task } from "#schema";

import { claudeModelVersion, isClaudeAlias } from "../../shared/claude-models.js";
import { composerDraftKey } from "../../shared/prompt-drafts.js";
import type { ClaudeDiscovery } from "../agents/catalog.js";
import { transaction, type Database } from "../db/connection.js";
import { createRunsRepository } from "../repositories/runs.js";
import type { SettingsService } from "../services/settings.js";
import type { TasksService } from "../services/tasks.js";

type Fields = Record<string, unknown>;
type Pin = (alias: string) => string;

const isFields = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isAlias = (value: unknown): value is string =>
  typeof value === "string" && isClaudeAlias(value.trim());

function pinModel(fields: Fields, pin: Pin): Fields {
  const model = fields["model"];
  return isAlias(model) ? { ...fields, model: pin(model.trim()) } : fields;
}

/** Saved defaults and the unsent New task draft both keep a provider beside its model. */
function pinSelection(value: unknown, pin: Pin): unknown {
  if (!isFields(value)) return value;
  const next = value["provider"] === "claude" ? pinModel(value, pin) : { ...value };
  const saved = next["providerDefaults"];
  if (isFields(saved) && isFields(saved["claude"]))
    next["providerDefaults"] = { ...saved, claude: pinModel(saved["claude"], pin) };
  return next;
}

/** Hiding an alias hid the whole family, so hide every version that would now appear. */
function pinHidden(value: unknown, family: (alias: string) => string[]): unknown {
  if (!isFields(value) || !isFields(value["disabledModels"])) return value;
  const hidden = value["disabledModels"]["claude"];
  if (!Array.isArray(hidden)) return value;
  const claude = [
    ...new Set(hidden.flatMap((id: unknown) => (isAlias(id) ? family(id.trim()) : [id]))),
  ];
  return { ...value, disabledModels: { ...value["disabledModels"], claude } };
}

/**
 * Replaces aliases saved by older versions with the exact models they mean now, since pickers
 * list only exact versions. Claude is asked only while aliases remain, and any it can't resolve
 * are left alone.
 */
export async function pinClaudeAliases(
  db: Database,
  tasks: TasksService,
  settings: SettingsService,
  discover: () => Promise<ClaudeDiscovery>,
): Promise<void> {
  const runs = createRunsRepository(db);
  const isPinnable = (task: Task) => {
    if ((task.provider ?? "claude") !== "claude" || !task.model || !isClaudeAlias(task.model))
      return false;
    // A started task's alias is what's left of an unrecorded version, not a choice of the newest,
    // unless an exact run shows the user has since picked it.
    const started = runs.list({ taskId: task.id }).filter((run) => run.timing.startedAt !== null);
    return !started.length || started.some((run) => !isClaudeAlias(run.model));
  };
  const rewriteSettings = (
    pin: Pin,
    family: (alias: string) => string[],
    save: (setting: Parameters<SettingsService["update"]>[0]) => void,
  ) => {
    const rows = db
      .prepare(
        `SELECT scope, project_id, key FROM settings
        WHERE key IN ('agent.defaults', 'agent.visibility', ?) AND deleted_at IS NULL
          AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE deleted_at IS NULL))`,
      )
      .all(composerDraftKey);
    for (const row of rows) {
      const identity = {
        scope: row["scope"] === "app" ? ("app" as const) : ("project" as const),
        projectId: row["project_id"] === null ? null : String(row["project_id"]),
        key: String(row["key"]),
      };
      const value = settings.get(identity)?.value;
      const next =
        identity.key === "agent.visibility" ? pinHidden(value, family) : pinSelection(value, pin);
      if (JSON.stringify(next) !== JSON.stringify(value))
        save({ ...identity, value: next as Parameters<typeof save>[0]["value"] });
    }
  };

  let found = tasks.list({}).some(isPinnable);
  if (!found)
    rewriteSettings(
      (alias) => `${alias}?`,
      (alias) => [`${alias}?`],
      () => (found = true),
    );
  if (!found) return;

  const { catalog, aliases } = await discover();
  const pin: Pin = (alias) => aliases.get(alias) ?? alias;
  const family = (alias: string) => {
    const versions = catalog.models
      .map((model) => model.id)
      .filter((id) => id === aliases.get(alias) || claudeModelVersion(id)?.alias === alias);
    return versions.length ? versions : [alias];
  };
  transaction(db, () => {
    rewriteSettings(pin, family, settings.update);
    for (const task of tasks.list({}))
      if (isPinnable(task)) tasks.recordModel(task.id, pin(task.model!));
  });
}
