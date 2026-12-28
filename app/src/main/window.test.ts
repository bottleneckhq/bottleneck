import type { BrowserWindow } from "electron";
import { expect, test, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: {}, shell: {} }));
const { showBehind, windowButtonPosition, zoomWindow } = await import("./window.js");

test.each([
  [1, { x: 16, y: 21 }],
  [1.2, { x: 19, y: 27 }],
  [1 / 1.2, { x: 13, y: 16 }],
  [0.25, { x: 4, y: 0 }],
])("centers the window buttons in the navbar at zoom %f", (zoom, position) => {
  expect(windowButtonPosition(zoom)).toEqual(position);
});

test.each([
  [1, 0.5, 1.5],
  [1, -0.5, 0.5],
  [1, null, 0],
  [8.5, 0.5, 8.5],
  [-7.5, -0.5, -7.5],
])("zooms from level %f by %s to %f", (level, step, expected) => {
  const setZoomLevel = vi.fn();
  zoomWindow(
    {
      isFullScreen: () => false,
      setWindowButtonPosition: vi.fn(),
      webContents: { getZoomLevel: () => level, getZoomFactor: () => 1, setZoomLevel },
    } as unknown as BrowserWindow,
    step,
  );
  expect(setZoomLevel).toHaveBeenCalledExactlyOnceWith(expected);
});

test("shows a background window behind others without focusing it", () => {
  const calls: string[] = [];
  const record = (name: string) => () => calls.push(name);
  showBehind({
    setOpacity: (value: number) => calls.push(`opacity ${value}`),
    showInactive: record("showInactive"),
    blur: record("blur"),
    show: record("show"),
    focus: record("focus"),
  } as unknown as BrowserWindow);
  expect(calls).toEqual(["opacity 0", "showInactive", "blur", "opacity 1"]);
});
