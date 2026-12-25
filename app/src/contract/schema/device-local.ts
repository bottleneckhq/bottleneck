import { z } from "zod";

import { agentProviderSchema } from "./enums.js";
import { timestampSchema } from "./record.js";
import { uuidV7Schema } from "./uuid.js";

/**
 * Device-local rows are not syncable records. They have no tombstone and are
 * keyed by the entity plus `deviceId`. Absolute paths live only here.
 */

export const projectDeviceLocalSchema = z.object({
  projectId: uuidV7Schema,
  deviceId: uuidV7Schema,
  repoPath: z.string().min(1),
  extraDirectoryPaths: z.array(z.string().min(1)),
  updatedAt: timestampSchema,
});

export type ProjectDeviceLocal = z.infer<typeof projectDeviceLocalSchema>;

/** Absolute worktree path for an artifact whose `kind` is `worktree`. */
export const artifactDeviceLocalSchema = z.object({
  artifactId: uuidV7Schema,
  deviceId: uuidV7Schema,
  worktreePath: z.string().min(1),
  /** The extra directory it was made from; null for the project folder. */
  sourcePath: z.string().min(1).nullable(),
  updatedAt: timestampSchema,
});

export type ArtifactDeviceLocal = z.infer<typeof artifactDeviceLocalSchema>;

/** Where this device finds a provider CLI. The command string for `custom` lives here too. */
export const cliExecutableDeviceLocalSchema = z.object({
  deviceId: uuidV7Schema,
  provider: agentProviderSchema,
  executablePath: z.string().min(1),
  updatedAt: timestampSchema,
});

export type CliExecutableDeviceLocal = z.infer<typeof cliExecutableDeviceLocalSchema>;
