import { z } from "zod";

import { uuidV7Schema } from "./uuid.js";

/**
 * UTC time as Unix epoch milliseconds.
 * Chosen over ISO strings so last-write-wins compares numerically and the
 * value matches the timestamp inside a UUIDv7. SQLite can store it as an integer.
 */
export const timestampSchema = z.number().int().nonnegative();

export type Timestamp = z.infer<typeof timestampSchema>;

/**
 * Names that are device-local. Syncable records reject them so a repo path,
 * worktree path, original folder, or CLI path cannot ride along in a sync payload.
 */
export const DEVICE_LOCAL_FIELD_NAMES = [
  "repoPath",
  "extraDirectoryPaths",
  "worktreePath",
  "sourcePath",
  "executablePath",
] as const;

export type DeviceLocalFieldName = (typeof DEVICE_LOCAL_FIELD_NAMES)[number];

const syncableRecordShape = {
  id: uuidV7Schema,
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
  deletedAt: timestampSchema.nullable(),
  deviceId: uuidV7Schema,
};

/**
 * Loose on purpose: unknown keys are kept so a newer writer can sync a field
 * this version does not know yet. Known device-local names are still rejected.
 */
export function syncableObject<const T extends Record<string, z.ZodType>>(shape: T) {
  return z
    .looseObject({
      ...syncableRecordShape,
      ...shape,
    })
    .superRefine((value, ctx) => {
      for (const key of DEVICE_LOCAL_FIELD_NAMES) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `${key} is device-local and cannot be stored on a syncable record`,
          });
        }
      }
    });
}

export const syncableRecordSchema = syncableObject({});

export type SyncableRecord = z.infer<typeof syncableRecordSchema>;
