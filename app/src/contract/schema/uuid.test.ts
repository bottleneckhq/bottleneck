import { afterEach, describe, expect, test, vi } from "vitest";

import { uuidv7, uuidv7Timestamp, uuidV7Schema } from "./uuid.js";

describe("uuidv7", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each([0, 1, 0xffffffffffff])("round-trips boundary timestamp %s", (timestamp) => {
    expect(uuidv7Timestamp(uuidv7(timestamp))).toBe(timestamp);
  });

  test.each([-1, 1.5, 0x1000000000000, NaN, Infinity, -Infinity])(
    "rejects timestamp %s outside the 48-bit integer range",
    (timestamp) => {
      expect(() => uuidv7(timestamp)).toThrow(/48 bits/);
    },
  );

  test.each([
    "not-a-uuid",
    "00000000-0000-4000-8000-000000000000",
    "00000000-0000-7000-0000-000000000000",
    "00000000000070008000000000000000",
    "00000000-0000-7000-8000-000000000000-extra",
  ])("rejects malformed or non-v7 ID %s in both helpers", (id) => {
    expect(uuidV7Schema.safeParse(id).success).toBe(false);
    expect(() => uuidv7Timestamp(id)).toThrow(/UUIDv7/);
  });

  test("embeds the timestamp and sets the version and variant", () => {
    const timestamp = 1_700_000_000_000;
    const id = uuidv7(timestamp);

    expect(uuidV7Schema.safeParse(id).success).toBe(true);
    expect(uuidv7Timestamp(id)).toBe(timestamp);
    expect(id.charAt(14)).toBe("7");
    expect("89ab").toContain(id.charAt(19));
  });

  test("sorts in generation order", () => {
    const ids = Array.from({ length: 50 }, () => uuidv7());
    expect([...ids].sort()).toEqual(ids);
  });

  test("orders explicit timestamps lexicographically", () => {
    const earlier = uuidv7(1_700_000_000_000);
    const later = uuidv7(1_700_000_000_050);
    expect(earlier < later).toBe(true);
  });

  test("stamps a clock call with the current time", () => {
    const before = Date.now();
    const id = uuidv7();
    const timestamp = uuidv7Timestamp(id);
    expect(timestamp).toBeGreaterThanOrEqual(before);
    expect(timestamp).toBeLessThanOrEqual(Date.now() + 1);
  });

  test("rejects timestamps that are not 48-bit integers", () => {
    expect(() => uuidv7(-1)).toThrow(/48 bits/);
    expect(() => uuidv7(1.5)).toThrow(/48 bits/);
    expect(() => uuidv7Timestamp("not-a-uuid")).toThrow(/UUIDv7/);
  });

  test("rejects a UUIDv4", () => {
    expect(uuidV7Schema.safeParse("00000000-0000-4000-8000-000000000000").success).toBe(false);
  });

  test("explicit timestamps do not advance the monotonic clock generator", () => {
    // Freeze at the generator's current time without resetting its monotonic state.
    const now = uuidv7Timestamp(uuidv7());
    vi.spyOn(Date, "now").mockReturnValue(now);
    const first = uuidv7();
    uuidv7(0xffffffffffff);
    const second = uuidv7();
    expect(uuidv7Timestamp(first)).toBe(now);
    expect(uuidv7Timestamp(second)).toBe(now);
    expect(first < second).toBe(true);
    expect(first).not.toBe(second);
  });
});
