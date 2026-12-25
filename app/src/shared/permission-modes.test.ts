import { expect, test } from "vitest";
import { isModeShortcut, nextPermissionMode, permissionModes } from "./permission-modes.js";

const event = {
  key: "Tab",
  shiftKey: true,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  repeat: false,
  isComposing: false,
  defaultPrevented: false,
};
test("Shift+Tab reserves only the intended unmodified, nonrepeating editor shortcut", () => {
  expect(isModeShortcut(event)).toBe(true);
  for (const override of [
    { shiftKey: false },
    { key: "Enter" },
    { metaKey: true },
    { ctrlKey: true },
    { altKey: true },
    { repeat: true },
    { isComposing: true },
    { defaultPrevented: true },
  ])
    expect(isModeShortcut({ ...event, ...override })).toBe(false);
});
test("native cycling wraps, skips unavailable choices, and never offers native full-access Codex presets", () => {
  const modes = permissionModes("claude").map((mode) => ({
    ...mode,
    available: mode.id === "manual" || mode.id === "plan",
  }));
  expect(nextPermissionMode(modes, "manual")).toBe("plan");
  expect(nextPermissionMode(modes, "plan")).toBe("manual");
  expect(nextPermissionMode([], null)).toBeNull();
  expect(permissionModes("codex").map((mode) => mode.id)).not.toContain("danger-full-access");
  expect(permissionModes("custom")).toEqual([]);
});
