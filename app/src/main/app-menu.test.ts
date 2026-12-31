import type { MenuItemConstructorOptions } from "electron";
import { expect, test, vi } from "vitest";

vi.mock("electron", () => ({ Menu: {}, BrowserWindow: {}, shell: {} }));
const { appMenuTemplate } = await import("./app-menu.js");

function items(template: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return template.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? items(item.submenu) : []),
  ]);
}

test.each(["darwin", "win32", "linux"] as const)(
  "gives Cmd/Ctrl+W to the renderer instead of Close Window on %s",
  (platform) => {
    const onClose = vi.fn();
    const all = items(appMenuTemplate(platform, onClose, vi.fn(), vi.fn(), vi.fn()));
    expect(all.some((item) => item.role === "close" || item.role === "fileMenu")).toBe(false);
    expect(all.some((item) => item.role === "windowMenu")).toBe(false);
    const close = all.filter((item) => item.accelerator === "CmdOrCtrl+W");
    expect(close).toHaveLength(1);
    (close[0]!.click as () => void)();
    expect(onClose).toHaveBeenCalledOnce();
  },
);

test("keeps editing and quitting in the menu", () => {
  for (const platform of ["darwin", "win32"] as const) {
    const roles = items(appMenuTemplate(platform, vi.fn(), vi.fn(), vi.fn(), vi.fn())).map(
      (item) => item.role,
    );
    expect(roles).toContain("editMenu");
    expect(roles).toContain("quit");
  }
});

test("offers browser connection from the macOS app menu", () => {
  const connect = vi.fn();
  const template = (platform: NodeJS.Platform) =>
    appMenuTemplate(platform, vi.fn(), vi.fn(), vi.fn(), vi.fn(), connect);
  const command = (platform: NodeJS.Platform) =>
    items(template(platform)).find((item) => item.label === "Connect Browser Extension…");
  expect(command("linux")).toBeUndefined();
  (command("darwin")?.click as () => void)();
  expect(connect).toHaveBeenCalledOnce();
});

test.each([
  ["CmdOrCtrl+0", null],
  ["CmdOrCtrl+Plus", 0.5],
  ["CmdOrCtrl+-", -0.5],
])("zooms through onZoom for %s", (accelerator, step) => {
  const onZoom = vi.fn();
  const all = items(appMenuTemplate("darwin", vi.fn(), vi.fn(), onZoom, vi.fn()));
  const matches = all.filter((item) => item.accelerator === accelerator);
  expect(matches).toHaveLength(1);
  (matches[0]!.click as () => void)();
  expect(onZoom).toHaveBeenCalledExactlyOnceWith(step);
});

test("keeps the other View menu items", () => {
  const roles = items(appMenuTemplate("darwin", vi.fn(), vi.fn(), vi.fn(), vi.fn())).map(
    (item) => item.role,
  );
  expect(roles).toEqual(
    expect.arrayContaining(["reload", "forceReload", "toggleDevTools", "togglefullscreen"]),
  );
});

test.each([
  ["CmdOrCtrl+Shift+[", "["],
  ["CmdOrCtrl+Shift+]", "]"],
])("steps through tabs from the menu with %s", (accelerator, bracket) => {
  const onStepTab = vi.fn();
  const all = items(appMenuTemplate("darwin", vi.fn(), vi.fn(), vi.fn(), onStepTab));
  const match = all.find((item) => item.accelerator === accelerator);
  (match?.click as () => void)();
  expect(onStepTab).toHaveBeenCalledExactlyOnceWith(bracket);
});
