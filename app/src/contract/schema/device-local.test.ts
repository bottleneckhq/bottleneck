import { expect, test } from "vitest";

import {
  artifactDeviceLocalSchema,
  cliExecutableDeviceLocalSchema,
  projectDeviceLocalSchema,
  uuidv7,
} from "./index.js";

const deviceId = uuidv7(0);
const entityId = uuidv7(1);
const cases = [
  {
    name: "project",
    schema: projectDeviceLocalSchema,
    value: {
      projectId: entityId,
      deviceId,
      repoPath: "/repo",
      extraDirectoryPaths: [],
      updatedAt: 0,
    },
    invalid: [
      { repoPath: "" },
      { extraDirectoryPaths: [""] },
      { extraDirectoryPaths: "/extra" },
      { projectId: "invalid" },
    ],
  },
  {
    name: "artifact",
    schema: artifactDeviceLocalSchema,
    value: {
      artifactId: entityId,
      deviceId,
      worktreePath: "/worktree",
      sourcePath: null,
      updatedAt: 0,
    },
    invalid: [{ worktreePath: "" }, { sourcePath: "" }, { artifactId: "invalid" }],
  },
  {
    name: "CLI",
    schema: cliExecutableDeviceLocalSchema,
    value: { deviceId, provider: "custom", executablePath: "my-agent --interactive", updatedAt: 0 },
    invalid: [{ executablePath: "" }, { provider: "unknown" }],
  },
] as const;

test.each(cases)(
  "$name local data accepts paths/commands and strips unknown fields",
  ({ schema, value }) => {
    expect(schema.parse({ ...value, futureField: true })).toEqual(value);
  },
);

test.each(cases)("$name local data rejects invalid fields", ({ schema, value, invalid }) => {
  for (const patch of [...invalid, { deviceId: "invalid" }, { updatedAt: -1 }]) {
    expect(schema.safeParse({ ...value, ...patch }).success).toBe(false);
  }
});

test.each(cases)(
  "$name local fields are required without implicit defaults",
  ({ schema, value }) => {
    for (const key of Object.keys(value)) {
      const missing: Record<string, unknown> = { ...value };
      delete missing[key];
      expect(schema.safeParse(missing).success).toBe(false);
    }
  },
);
