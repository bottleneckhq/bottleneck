import { settingSchema, type Setting, type SettingScope } from "#schema";

import type { Database } from "../db/connection.js";

const fields = new Set([
  "id",
  "scope",
  "projectId",
  "key",
  "value",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

export function createSettingsRepository(db: Database) {
  return {
    find(input: { scope: SettingScope; projectId: string | null; key: string }): Setting | null {
      const row = db
        .prepare("SELECT * FROM settings WHERE scope = ? AND project_id IS ? AND key = ?")
        .get(input.scope, input.projectId, input.key);
      if (!row) return null;
      return settingSchema.parse({
        ...(JSON.parse(String(row["extra"])) as object),
        id: row["id"],
        scope: row["scope"],
        projectId: row["project_id"],
        key: row["key"],
        value: JSON.parse(String(row["value"])) as unknown,
        createdAt: row["created_at"],
        updatedAt: row["updated_at"],
        deletedAt: row["deleted_at"],
        deviceId: row["device_id"],
      });
    },
    save(input: Setting): Setting {
      const setting = settingSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(setting).filter(([key]) => !fields.has(key)));
      db.prepare(
        `INSERT INTO settings
        (id, scope, project_id, key, value, created_at, updated_at, deleted_at, device_id, extra)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
          deleted_at = excluded.deleted_at, extra = excluded.extra`,
      ).run(
        setting.id,
        setting.scope,
        setting.projectId,
        setting.key,
        JSON.stringify(setting.value),
        setting.createdAt,
        setting.updatedAt,
        setting.deletedAt,
        setting.deviceId,
        JSON.stringify(extra),
      );
      return setting;
    },
  };
}
