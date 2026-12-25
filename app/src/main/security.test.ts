import { expect, test } from "vitest";

import { isAllowedExternalUrl, isTrustedAppSender, isTrustedAppUrl } from "./security.js";

const file = "file:///Applications/Bottleneck.app/out/renderer/index.html";

test("trusts only the app's own pages", () => {
  expect(isTrustedAppUrl(file, undefined, file)).toBe(true);
  expect(isTrustedAppUrl(`${file}#/tasks`, undefined, file)).toBe(true);
  expect(isTrustedAppUrl("file:///tmp/evil.html", undefined, file)).toBe(false);
  expect(isTrustedAppUrl("http://localhost:5173/x", "http://localhost:5173", file)).toBe(true);
  expect(isTrustedAppUrl("http://localhost:5174/", "http://localhost:5173", file)).toBe(false);
  expect(isTrustedAppUrl("https://localhost:5173/", "http://localhost:5173", file)).toBe(false);
  expect(isTrustedAppUrl("data:text/html,evil", "file:///tmp/app.html", file)).toBe(false);
});

test("only the registered window's trusted top-level frame can invoke the API", () => {
  const trusted = (url: string) => isTrustedAppUrl(url, undefined, file);
  const frame = { url: file, parent: null };
  expect(isTrustedAppSender(7, frame, 7, trusted)).toBe(true);
  expect(isTrustedAppSender(8, frame, 7, trusted)).toBe(false);
  expect(isTrustedAppSender(7, { ...frame, parent: {} }, 7, trusted)).toBe(false);
  expect(isTrustedAppSender(7, null, 7, trusted)).toBe(false);
  expect(isTrustedAppSender(7, { ...frame, url: "https://evil.dev" }, 7, trusted)).toBe(false);
});

test("opens only web links externally", () => {
  expect(isAllowedExternalUrl("https://github.com/bottleneckhq/bottleneck")).toBe(true);
  expect(isAllowedExternalUrl("http://localhost:3000/")).toBe(true);
  expect(isAllowedExternalUrl("javascript:alert(1)")).toBe(false);
  expect(isAllowedExternalUrl("file:///etc/passwd")).toBe(false);
  expect(isAllowedExternalUrl("mailto:someone@example.com")).toBe(false);
  expect(isAllowedExternalUrl("https://github.com@evil.dev")).toBe(false);
  expect(isAllowedExternalUrl("https://user:secret@github.com")).toBe(false);
});
