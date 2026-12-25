import { expect, test } from "vitest";
import { toJSONSchema } from "zod";

import { operations } from "./operations.js";
import { eventsNotificationSchema, eventsSubscriptionSchema } from "./subscription.js";
import { API_COMPATIBILITY, API_VERSION } from "./version.js";

/**
 * Fails when an existing operation's input or output JSON Schema changes.
 * That includes removals, renames, retypes, and new required inputs.
 * Update the snapshot only in a PR that means to change the contract.
 * Pre-release snapshots record intentional edits; compatibility is enforced
 * against released versions once there is a released client.
 *
 * Zod's `toJSONSchema` is used because zod-to-json-schema 3.x still reads
 * Zod 3 internals and emits an empty schema for these Zod 4 objects.
 */
test("operation contracts are stable", () => {
  expect(API_VERSION).toBe(1);
  expect(API_COMPATIBILITY).toBe("additive-only");

  const contract = {
    operations: Object.fromEntries(
      Object.entries(operations).map(([name, definition]) => [
        name,
        {
          input: toJSONSchema(definition.input),
          output: toJSONSchema(definition.output),
        },
      ]),
    ),
    events: {
      subscribe: toJSONSchema(eventsSubscriptionSchema),
      notification: toJSONSchema(eventsNotificationSchema),
    },
  };

  expect(contract).toMatchSnapshot();
});

test("operation names match their keys", () => {
  for (const [name, definition] of Object.entries(operations)) {
    expect(definition.name).toBe(name);
  }
});
