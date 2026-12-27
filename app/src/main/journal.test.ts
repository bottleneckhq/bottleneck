import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { addNote, readJournal, saveJournal } from "./journal.js";

const now = new Date(2026, 11, 3, 9, 5);
let root: string;
let path: string;
const read = () => readFileSync(path, "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bottleneck-journal-"));
  path = join(root, "app", "journal.md");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("creates the journal, then adds each note to the top with its local time", async () => {
  await addNote(path, "  Improve the checkboxes ", now);
  await addNote(path, "Another idea", new Date(2026, 11, 23, 14, 22));
  expect(read()).toBe(
    "# Journal\n\n- [ ] 2026-12-23 14:22 Another idea\n- [ ] 2026-12-03 09:05 Improve the checkboxes\n",
  );
});

test("keeps every line of a note in its list item", async () => {
  await addNote(path, "First\r\nSecond\n\n- Third", now);
  expect(read()).toContain("- [ ] 2026-12-03 09:05 First\n  Second\n\n  - Third\n");
});

test("leaves edits alone and adds above the first dated note", async () => {
  await addNote(path, "Old", now);
  const edited = "My journal\n- [x] 2026-12-01 08:00 Café (done: 102119f)";
  writeFileSync(path, edited);
  await addNote(path, "New", now);
  expect(read()).toBe(edited.replace("- [x]", "- [ ] 2026-12-03 09:05 New\n- [x]"));
});

test.each([
  ["# Mine\n", "# Mine\n\n- [ ] 2026-12-03 09:05 New\n"],
  ["# Mine\n\nText\n", "# Mine\n\n- [ ] 2026-12-03 09:05 New\n\nText\n"],
  ["Text", "- [ ] 2026-12-03 09:05 New\n\nText"],
])("adds the first dated note below the title of %j", async (before, after) => {
  mkdirSync(join(root, "app"));
  writeFileSync(path, before);
  await addNote(path, "New", now);
  expect(read()).toBe(after);
});

test("shows an oldest-first journal newest first, and saves edits to it", async () => {
  mkdirSync(join(root, "app"));
  const original =
    "# Journal\n\n- [ ] 2026-12-01 08:00 A\n  more\n\n  - 2026-12-09 08:00 nested\n" +
    "- [x] 2026-12-02 08:00 B\nwrapped\n\n## Later\n\n- [ ] undated\n" +
    "- [ ] 2026-12-04 08:00 C\n- [ ] 2026-12-05 08:00 D";
  const sorted =
    "# Journal\n\n- [x] 2026-12-02 08:00 B\nwrapped\n- [ ] 2026-12-01 08:00 A\n  more\n\n" +
    "  - 2026-12-09 08:00 nested\n\n## Later\n\n- [ ] undated\n" +
    "- [ ] 2026-12-05 08:00 D\n- [ ] 2026-12-04 08:00 C";
  writeFileSync(path, original);
  expect(await readJournal(path)).toBe(sorted);
  expect(read()).toBe(original);

  // Saved text that is out of order again can still be edited further.
  expect(await saveJournal(path, { text: original, previous: sorted })).toMatchObject({
    saved: true,
  });
  expect(await saveJournal(path, { text: `${original}!`, previous: original })).toMatchObject({
    saved: true,
  });

  await addNote(path, "New", now);
  expect(read()).toBe(
    `${sorted.replace("- [x]", "- [ ] 2026-12-03 09:05 New\n- [x]").replace(" D\n", " D!\n")}`,
  );
});

test.each([" \n ", "", null, { text: "x" }, "x".repeat(20_001)])(
  "refuses an invalid note without creating the file",
  async (input) => {
    await expect(addNote(path, input, now)).rejects.toThrow();
    expect(() => read()).toThrow("ENOENT");
  },
);

test("saves an edit only over the text it began from", async () => {
  expect(await readJournal(path)).toBe("");
  expect(await saveJournal(path, { text: "One\n", previous: "" })).toEqual({
    saved: true,
    text: "One\n",
  });
  writeFileSync(path, "One, edited by an agent\n");
  expect(await saveJournal(path, { text: "Mine\n", previous: "One\n" })).toEqual({
    saved: false,
    text: "One, edited by an agent\n",
  });
  expect(await readJournal(path)).toBe("One, edited by an agent\n");
  await expect(saveJournal(path, { text: "Mine" })).rejects.toThrow();
  expect(readdirSync(join(root, "app"))).toEqual(["journal.md"]);
});

test("keeps a note that is added while an edit saves", async () => {
  await addNote(path, "Old", now);
  const previous = read();
  const text = previous.replace("[ ]", "[x]");
  await Promise.all([saveJournal(path, { text, previous }), addNote(path, "New", now)]);
  expect(read()).toBe(text.replace("- [x]", "- [ ] 2026-12-03 09:05 New\n- [x]"));
});

test("saves through a link to the journal", async () => {
  const target = join(root, "notes.md");
  writeFileSync(target, "Old");
  mkdirSync(join(root, "app"));
  symlinkSync(target, path);
  await saveJournal(path, { text: "New", previous: "Old" });
  expect(readFileSync(target, "utf8")).toBe("New");
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
});
