import { expect, test } from "vitest";

import { browserRequestSchema, browserUrl, forwardedShortcut } from "./browser.js";

test("typed addresses open local servers over http and other sites over https", () => {
  expect(browserUrl("localhost:3000")).toBe("http://localhost:3000/");
  expect(browserUrl(":5173/app")).toBe("http://localhost:5173/app");
  expect(browserUrl("127.0.0.1:8080")).toBe("http://127.0.0.1:8080/");
  expect(browserUrl("app.localhost")).toBe("http://app.localhost/");
  expect(browserUrl("[::1]:4000")).toBe("http://[::1]:4000/");
  expect(browserUrl("example.com/docs?q=1")).toBe("https://example.com/docs?q=1");
  expect(browserUrl("  https://example.com  ")).toBe("https://example.com/");
  expect(browserUrl("http://example.com")).toBe("http://example.com/");
  expect(browserUrl("devbox:8000")).toBe("https://devbox:8000/");
});

test("file addresses open files on this computer only", () => {
  expect(browserUrl("file:///Users/me/site/index.html#top")).toBe(
    "file:///Users/me/site/index.html#top",
  );
  expect(browserUrl(" file:///Users/me/my site/index.html ")).toBe(
    "file:///Users/me/my%20site/index.html",
  );
  expect(browserUrl("file://localhost/tmp/a.html")).toBe("file:///tmp/a.html");
  expect(browserUrl("file://server/share/a.html")).toBeNull();
});

test("text that isn't a page address opens nothing", () => {
  for (const text of [
    "",
    "   ",
    "how to center a div",
    "typo",
    "javascript:alert(1)",
    "ftp://example.com",
    "https://user:pass@example.com",
    "mailto:someone@example.com",
  ])
    expect(browserUrl(text)).toBeNull();
});

test("a focused page passes the shell's Cmd/Ctrl shortcuts on and keeps editing keys", () => {
  const key = (key: string, code: string, shift = false) => forwardedShortcut({ key, code, shift });
  expect(key("[", "BracketLeft")).toEqual({ key: "[", code: "BracketLeft", shiftKey: false });
  expect(key("}", "BracketRight", true)).toEqual({
    key: "}",
    code: "BracketRight",
    shiftKey: true,
  });
  expect(key("1", "Digit1")).not.toBeNull();
  expect(key("D", "KeyD", true)).not.toBeNull();
  expect(key("B", "KeyB", true)).toBeNull();
  for (const [name, code] of [
    [",", "Comma"],
    ["b", "KeyB"],
    ["j", "KeyJ"],
    ["k", "KeyK"],
    ["n", "KeyN"],
    ["p", "KeyP"],
    ["t", "KeyT"],
    ["u", "KeyU"],
    ["l", "KeyL"],
  ] as const)
    expect(key(name, code)).not.toBeNull();
  for (const [name, code] of [
    ["c", "KeyC"],
    ["v", "KeyV"],
    ["z", "KeyZ"],
    ["a", "KeyA"],
    ["f", "KeyF"],
  ] as const)
    expect(key(name, code)).toBeNull();
  expect(key("!", "Digit1", true)).toBeNull();
});

test("requests name a page and are checked before main acts on them", () => {
  const id = "0b9ec7f0-3a4e-4d36-9e44-0e7a1f1d8f6b";
  expect(browserRequestSchema.safeParse({ action: "reload", id }).success).toBe(true);
  expect(
    browserRequestSchema.safeParse({
      action: "show",
      id,
      bounds: { x: 0, y: 40, width: 600, height: 400 },
    }).success,
  ).toBe(true);
  expect(browserRequestSchema.safeParse({ action: "reload", id: "page" }).success).toBe(false);
  expect(browserRequestSchema.safeParse({ action: "print", id }).success).toBe(false);
  expect(
    browserRequestSchema.safeParse({
      action: "show",
      id,
      bounds: { x: 0, y: 0, width: -1, height: 10 },
    }).success,
  ).toBe(false);
});
