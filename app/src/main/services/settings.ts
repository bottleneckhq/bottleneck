import type { Operations } from "#api";
import { uuidv7, type Setting } from "#schema";
import type { z } from "zod";

import {
  disabledModIds,
  modManifestSchema,
  modOrder,
  modsSettingKey,
  newPaneMods,
  terminalEnabledModIds,
} from "../../contract/mod/index.js";
import { transaction, type Database } from "../db/connection.js";
import { ApiError } from "../ipc/router.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsRepository } from "../repositories/settings.js";

type Identity = z.output<Operations["settings.get"]["input"]>;

export function createSettingsService(db: Database, deviceId: string, now = Date.now) {
  const settings = createSettingsRepository(db);
  const projects = createProjectsRepository(db);
  function validateScope(input: Identity) {
    if ((input.scope === "app") !== (input.projectId === null))
      throw new ApiError("invalid_input", "Invalid setting scope");
    if (input.projectId !== null) {
      const project = projects.get(input.projectId);
      if (!project || project.deletedAt !== null)
        throw new ApiError("not_found", "Project not found");
    }
  }
  /** Tombstones the app settings that match, without their values. Call it in a transaction. */
  function clear(condition: string, ...params: (string | number)[]) {
    const timestamp = now();
    const deleted = db
      .prepare(
        `UPDATE settings SET value = 'null', extra = '{}',
          updated_at = MAX(?, updated_at + 1), deleted_at = MAX(?, updated_at + 1)
        WHERE scope = 'app' AND project_id IS NULL AND ${condition}
          AND (deleted_at IS NULL OR value != 'null' OR extra != '{}')
        RETURNING id, updated_at`,
      )
      .all(timestamp, timestamp, ...params);
    for (const row of deleted)
      db.prepare(
        "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('setting', ?, ?)",
      ).run(row["id"]!, row["updated_at"]!);
  }
  const service = {
    get(input: Identity): Setting | null {
      validateScope(input);
      const setting = settings.find(input);
      return setting?.deletedAt === null ? setting : null;
    },
    update(input: z.output<Operations["settings.update"]["input"]>): Setting {
      validateScope(input);
      return transaction(db, () => {
        const previous = settings.find(input);
        if (
          previous?.deletedAt === null &&
          JSON.stringify(previous.value) === JSON.stringify(input.value)
        )
          return previous;
        const timestamp = previous ? Math.max(now(), previous.updatedAt + 1) : now();
        const setting = settings.save(
          previous
            ? { ...previous, value: input.value, updatedAt: timestamp, deletedAt: null }
            : {
                ...input,
                id: uuidv7(),
                createdAt: timestamp,
                updatedAt: timestamp,
                deletedAt: null,
                deviceId,
              },
        );
        db.prepare(
          "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('setting', ?, ?)",
        ).run(setting.id, setting.updatedAt);
        return setting;
      });
    },
    /** Deletes an app setting. Internal; unavailable through the public settings API. */
    remove(key: string): void {
      transaction(db, () => clear("key = ?", key));
    },
    /** Internal desktop lifecycle cleanup; unavailable through the public settings API. */
    deleteModData(modId: string): void {
      const id = modManifestSchema.shape.id.parse(modId);
      transaction(db, () => {
        const prefix = `mod.${id}:`;
        clear("substr(key, 1, ?) = ?", prefix.length, prefix);
        const identity = { scope: "app", projectId: null, key: modsSettingKey } as const;
        const previous = service.get(identity);
        const ids = disabledModIds(previous?.value);
        const order = modOrder(previous?.value);
        const terminals = terminalEnabledModIds(previous?.value, deviceId);
        // A reinstalled mod starts over, so it isn't listed in new panes until turned on.
        const { [id]: chosen, ...inNewPanes } = newPaneMods(previous?.value) ?? {};
        if (
          ids.includes(id) ||
          order.includes(id) ||
          terminals.includes(id) ||
          chosen !== undefined
        ) {
          const value = previous!.value as Record<string, unknown>;
          service.update({
            ...identity,
            value: {
              ...value,
              ...(ids.includes(id) && { disabledIds: ids.filter((item) => item !== id) }),
              ...(order.includes(id) && { order: order.filter((item) => item !== id) }),
              ...(terminals.includes(id) && {
                terminalEnabledIds: terminals.filter((item) => item !== id),
              }),
              ...(chosen !== undefined && { inNewPanes }),
            },
          });
        }
      });
    },
  };
  return service;
}

export type SettingsService = ReturnType<typeof createSettingsService>;
