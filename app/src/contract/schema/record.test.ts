import { expect, test } from "vitest";
import { z } from "zod";

import {
  DEVICE_LOCAL_FIELD_NAMES,
  syncableObject,
  syncableRecordSchema,
  timestampSchema,
  uuidv7,
} from "./index.js";

const record = {
  id: uuidv7(0),
  deviceId: uuidv7(1),
  createdAt: 0,
  updatedAt: 1,
  deletedAt: null,
};

test.each([0, 1, 1_700_000_000_000, Number.MAX_SAFE_INTEGER])("accepts timestamp %s", (value) => {
  expect(timestampSchema.parse(value)).toBe(value);
});

test.each([-1, 0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, "0", null, undefined])(
  "rejects invalid timestamp %s",
  (value) => {
    expect(timestampSchema.safeParse(value).success).toBe(false);
  },
);

test("syncable records preserve unknown fields and accept tombstones", () => {
  const value = { ...record, deletedAt: 2, futureField: { nested: [true, null] } };
  expect(syncableRecordSchema.parse(value)).toEqual(value);
});

test.each(Object.keys(record))("record field %s is required without an implicit default", (key) => {
  const value: Record<string, unknown> = { ...record };
  delete value[key];
  expect(syncableRecordSchema.safeParse(value).success).toBe(false);
});

test.each([
  ["id", "00000000-0000-4000-8000-000000000000"],
  ["deviceId", "not-a-uuid"],
  ["createdAt", -1],
  ["updatedAt", 0.5],
  ["deletedAt", "2026-01-01"],
])("rejects invalid record field %s", (key, value) => {
  expect(syncableRecordSchema.safeParse({ ...record, [key]: value }).success).toBe(false);
});

test.each(DEVICE_LOCAL_FIELD_NAMES)(
  "rejects device-local field %s even when null or undefined",
  (key) => {
    for (const value of ["/tmp/local", [], null, undefined]) {
      const result = syncableRecordSchema.safeParse({ ...record, [key]: value });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ path: [key], code: "custom" })]),
        );
      }
    }
  },
);

test("syncableObject validates added fields and retains forward-compatible data", () => {
  const schema = syncableObject({ name: z.string().min(1) });
  const value = { ...record, name: "Custom record", futureField: 42 };
  expect(schema.parse(value)).toEqual(value);
  expect(schema.safeParse(record).success).toBe(false);
  expect(schema.safeParse({ ...value, name: "" }).success).toBe(false);
  expect(schema.safeParse({ ...value, executablePath: "/usr/bin/cli" }).success).toBe(false);
});
