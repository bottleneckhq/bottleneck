import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";

import { maxFileBytes } from "../shared/files.js";
import { listFiles, readDocument, saveDocument } from "./files.js";

let temp: string;
let workspace: string;
let outside: string;

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), "bottleneck-files-")));
  workspace = join(temp, "workspace");
  outside = join(temp, "outside.markdown");
  await mkdir(workspace);
  await writeFile(outside, "# Outside");
});

afterEach(() => rm(temp, { recursive: true, force: true }));

test("keeps the tree in the workspace and opens linked Markdown outside it read-only", async () => {
  await mkdir(join(workspace, ".git"));
  await mkdir(join(workspace, "docs"));
  await writeFile(join(workspace, "main.ts"), "export {};");
  await symlink(outside, join(workspace, "escape.md"));
  await expect(listFiles(workspace, "")).resolves.toEqual([
    { kind: "directory", name: "docs" },
    { kind: "file", name: "main.ts" },
  ]);
  await expect(listFiles(workspace, "../")).rejects.toThrow("Invalid workspace path");
  await expect(listFiles(workspace, ".git")).rejects.toThrow("Invalid workspace path");
  await expect(readDocument(workspace, { kind: "entry", path: "escape.md" })).rejects.toThrow(
    "outside the workspace",
  );

  const selection = { kind: "link", href: pathToFileURL(outside).href } as const;
  await expect(readDocument(workspace, selection)).resolves.toMatchObject({
    text: "# Outside",
    markdown: true,
    editable: false,
  });
  await expect(
    saveDocument(() => workspace, selection, outside, "# Outside", "# Changed"),
  ).rejects.toThrow("read-only");
  await expect(readFile(outside, "utf8")).resolves.toBe("# Outside");
});

test("bounds reads and refuses binary files", async () => {
  await writeFile(join(workspace, "bad.bin"), Buffer.from([0, 1, 2]));
  await writeFile(join(workspace, "large.md"), Buffer.alloc(maxFileBytes + 1, 65));
  await expect(readDocument(workspace, { kind: "entry", path: "bad.bin" })).rejects.toThrow(
    "binary",
  );
  await expect(readDocument(workspace, { kind: "entry", path: "large.md" })).rejects.toThrow(
    "1 MiB",
  );
});

test("one of two concurrent edits wins and preserves executable permissions", async () => {
  const path = join(workspace, "script.sh");
  await writeFile(path, "echo original\n");
  if (process.platform !== "win32") await chmod(path, 0o751);
  const mode = (await stat(path)).mode & 0o777;
  const selection = { kind: "entry", path: "script.sh" } as const;
  const save = (text: string) =>
    saveDocument(() => workspace, selection, path, "echo original\n", text);
  const [first, second] = await Promise.allSettled([save("echo first\n"), save("echo second\n")]);
  expect(first.status).toBe("fulfilled");
  expect(second.status).toBe("rejected");
  await expect(readFile(path, "utf8")).resolves.toBe("echo first\n");
  expect((await stat(path)).mode & 0o777).toBe(mode);
  await expect(listFiles(workspace, "")).resolves.toEqual([{ kind: "file", name: "script.sh" }]);
});
