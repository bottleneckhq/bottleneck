import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { GENERAL_PROJECT_ID, uuidv7 } from "#schema";

import { botIdentity, prepareBotFolder } from "./bot.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { migrations } from "./db/migrations/index.js";
import { ensureGeneralProject, moveGeneralFolder, writeGeneralInstructions } from "./general.js";
import { createProjectsRepository } from "./repositories/projects.js";

let root: string;
let general: string;
const read = (...path: string[]) => readFileSync(join(...path), "utf8");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "bottleneck-general-")));
  general = join(root, "app");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const paths = (folder: string) => ({
  journal: join(folder, "journal.md"),
  mods: join(folder, "mods"),
  modGuide: join(folder, "mod-authoring.md"),
});

test("moves mods and the user's notes out of the shared folder", async () => {
  await writeGeneralInstructions(root, paths(root));
  // Earlier builds didn't write the guide as its own file.
  rmSync(paths(root).modGuide);
  writeFileSync(join(root, "AGENTS.md"), `${read(root, "AGENTS.md")}\nMy notes\n`);
  mkdirSync(join(root, "mods", "personal.example"), { recursive: true });
  writeFileSync(join(root, "mods", "personal.example", "index.js"), "mod");

  await moveGeneralFolder(root, general);
  await writeGeneralInstructions(general, paths(general));

  expect(readdirSync(root)).toEqual(["app"]);
  expect(read(general, "mods", "personal.example", "index.js")).toBe("mod");
  expect(read(general, "CLAUDE.md")).toBe("@AGENTS.md\n");
  const agents = read(general, "AGENTS.md");
  expect(agents).toContain("My notes");
  expect(agents).toContain(`Personal mods live in \`${join(general, "mods")}\``);
  expect(agents).not.toContain(`Personal mods live in \`${join(root, "mods")}\``);
});

// Codex stops reading instructions at 32 KiB.
const limit = 32 * 1024;

test.each([
  ["General", (folder: string) => writeGeneralInstructions(folder, paths(general))],
  ["Bot", (folder: string) => prepareBotFolder(folder, paths(general))],
] as const)("%s's instructions fit, and point to the long mod guide", async (name, write) => {
  await mkdir(general, { recursive: true });
  const folder = name === "Bot" ? join(root, "bots", "bot") : general;
  await write(folder);
  expect(read(folder, "CLAUDE.md")).toBe("@AGENTS.md\n");
  const agents = read(folder, "AGENTS.md");
  expect(Buffer.byteLength(agents)).toBeLessThan(limit);
  expect(agents.includes(botIdentity)).toBe(name === "Bot");
  expect(agents).toContain("bottleneck add --project <name>");
  expect(agents).toContain("bottleneck edit <id>");
  expect(agents).toContain("bottleneck archive <id>");
  expect(agents).toContain("only when the user asks for that action");
  expect(agents).toContain("ask the user before passing `--discard`");
  for (const path of Object.values(paths(general))) expect(agents).toContain(`\`${path}\``);
  expect(agents).not.toContain("# Creating mods for users");
});

test("updates managed sections without touching the user's text around them", async () => {
  await mkdir(general, { recursive: true });
  const old = [
    "Notes above",
    "<!-- bottleneck:start — Bottleneck replaces this section on launch. Add your own notes outside it. -->",
    "# Creating mods for users, as earlier builds embedded it",
    "<!-- bottleneck:end -->",
    "Notes below",
  ].join("\n");
  const bot = join(root, "bots", "bot");
  await mkdir(bot, { recursive: true });
  const files = [join(general, "AGENTS.md"), paths(general).modGuide, join(bot, "AGENTS.md")];
  for (const file of files) writeFileSync(file, old);
  writeFileSync(join(bot, "CLAUDE.md"), "My own file");

  await writeGeneralInstructions(general, paths(general));
  await prepareBotFolder(bot, paths(general));

  for (const file of files) {
    expect(read(file)).toMatch(/^Notes above\n[^]*\nNotes below$/);
    expect(read(file)).not.toContain("as earlier builds embedded it");
  }
  expect(read(paths(general).modGuide)).toContain("# Creating mods for users");
  expect(read(bot, "CLAUDE.md")).toBe("My own file");
});

test("moves nothing on a new profile and never replaces existing files", async () => {
  await moveGeneralFolder(root, general);
  expect(readdirSync(general)).toEqual([]);

  writeFileSync(join(general, "AGENTS.md"), "current");
  writeFileSync(join(root, "AGENTS.md"), "from an older build");
  await moveGeneralFolder(root, general);
  expect(read(general, "AGENTS.md")).toBe("current");
  expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
});

test("points an existing General project at its new folder", async () => {
  const db = openDatabase(":memory:");
  try {
    migrate(db, migrations);
    const deviceId = uuidv7();
    const projects = createProjectsRepository(db);
    await ensureGeneralProject(db, deviceId, { root, mods: join(root, "mods") });
    expect(projects.getLocal(GENERAL_PROJECT_ID, deviceId)?.repoPath).toBe(root);

    await moveGeneralFolder(root, general);
    await ensureGeneralProject(db, deviceId, { root: general, mods: join(general, "mods") });
    expect(projects.getLocal(GENERAL_PROJECT_ID, deviceId)).toMatchObject({
      repoPath: general,
      extraDirectoryPaths: [],
    });
  } finally {
    db.close();
  }
});
