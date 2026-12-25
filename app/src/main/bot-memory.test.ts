import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadMemory, memoryLimit } from "./bot-memory.js";
import { prepareBotFolder } from "./bot.js";

let folder: string;
let file: string;
const prepare = () =>
  prepareBotFolder(folder, { journal: "/journal.md", mods: "/mods", modGuide: "/guide.md" });

beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "bottleneck-memory-")));
  file = join(folder, "memory.md");
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

test("creates the memory when missing, says how to use it, and never overwrites it", async () => {
  await prepare();
  expect(readFileSync(file, "utf8")).toContain("You can edit or delete anything here");
  expect(readFileSync(join(folder, "AGENTS.md"), "utf8")).toContain(`\`${file}\` holds the user's`);

  for (const text of ["My own words", ""]) {
    writeFileSync(file, text);
    await prepare();
    expect(readFileSync(file, "utf8")).toBe(text);
  }
});

test("loads a bounded number of whole entries and says when there are more", () => {
  const entry = (index: number) => `- [everything] Préférence ${index} 🙂`;
  const short = Array.from({ length: 5 }, (_, index) => entry(index)).join("\n");
  writeFileSync(file, short);
  expect(loadMemory(folder)).toContain(`<memory>\n${short}\n</memory>`);
  expect(loadMemory(folder)).not.toContain("too long");

  const all = Array.from({ length: 1000 }, (_, index) => entry(index));
  writeFileSync(file, all.join("\n"));
  const loaded = loadMemory(folder);
  expect(Buffer.byteLength(loaded)).toBeLessThan(memoryLimit + 1024);
  expect(loaded).toContain("too long to load in full");
  const lines = /<memory>\n([^]*)\n<\/memory>/.exec(loaded)![1]!.split("\n");
  expect(lines).toEqual(all.slice(0, lines.length));

  // One long line has no boundary to cut at, and the limit splits a character.
  writeFileSync(file, `a${"🙂".repeat(memoryLimit)}`);
  expect(loadMemory(folder)).toContain("🙂\n</memory>");
  expect(loadMemory(folder)).not.toContain("\uFFFD");
});

test("a missing or unreadable memory doesn't stop the conversation", () => {
  expect(loadMemory(folder)).toContain("<memory>\n\n</memory>");
  mkdirSync(file);
  vi.spyOn(console, "error").mockImplementation(() => {});
  expect(loadMemory(folder)).toContain("could not be read");
});
