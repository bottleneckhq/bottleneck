import { uuidv7 } from "#schema";
import { expect, test } from "vitest";

import { eventsNotificationSchema, eventsSubscriptionSchema } from "./index.js";

const id = uuidv7(1);
const event = {
  id,
  deviceId: uuidv7(0),
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  taskId: id,
  runId: null,
  kind: "mod.future_event",
  message: null,
  data: { nested: [true, null, { key: "value" }] },
};

test("subscriptions accept no filters or combined filters and a resume cursor", () => {
  expect(eventsSubscriptionSchema.parse({})).toEqual({});
  const filters = { projectId: id, taskId: id, afterId: id };
  expect(eventsSubscriptionSchema.parse(filters)).toEqual(filters);
  expect(eventsSubscriptionSchema.parse({ ...filters, futureField: true })).toEqual(filters);
});

test.each(["projectId", "taskId", "afterId"])(
  "subscription %s accepts only UUIDv7 or omission",
  (key) => {
    expect(eventsSubscriptionSchema.parse({ [key]: id })).toEqual({ [key]: id });
    for (const value of [null, undefined, "invalid", "00000000-0000-4000-8000-000000000000"]) {
      expect(eventsSubscriptionSchema.safeParse({ [key]: value }).success).toBe(false);
    }
  },
);

test("notifications strip unknown envelope fields and preserve unknown event fields", () => {
  const futureEvent = { ...event, futureField: { keep: true } };
  expect(eventsNotificationSchema.parse({ event: futureEvent, futureEnvelope: true })).toEqual({
    event: futureEvent,
  });
});

test.each([
  {},
  { event: null },
  { event: { ...event, taskId: "invalid" } },
  { event: { ...event, kind: "" } },
  { event: { ...event, data: { callback: () => 1 } } },
  { event: { ...event, executablePath: "/usr/bin/agent" } },
])("rejects malformed notification %j", (value) => {
  expect(eventsNotificationSchema.safeParse(value).success).toBe(false);
});
