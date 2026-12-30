import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, expect, test } from "vitest";

import { resolveFileLink } from "./file-links.js";

let temp: string;
let project: string;
let outside: string;

beforeAll(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), "bottleneck-links-")));
  project = join(temp, "project");
  outside = join(temp, "outside");
  await mkdir(join(project, "docs", "app v1"), { recursive: true });
  await mkdir(join(project, "Tool.app"));
  await mkdir(outside);
  await writeFile(join(project, "README.md"), "");
  await writeFile(join(project, "docs", "app v1", "mods.md"), "");
  await writeFile(join(project, "main.go"), "");
  await writeFile(join(project, "run.command"), "");
  await writeFile(join(project, "build"), "");
  await chmod(join(project, "build"), 0o755);
  await writeFile(join(outside, "status.json"), "");
  await writeFile(join(outside, "install.command"), "");
  await symlink(join(outside, "install.command"), join(project, "notes.md"));
});
afterAll(() => rm(temp, { recursive: true, force: true }));

const open = (path: string) => ({ path, action: "open" });

test("opens relative, absolute, file URL, and encoded links", async () => {
  await expect(resolveFileLink("README.md", project)).resolves.toEqual(
    open(join(project, "README.md")),
  );
  await expect(resolveFileLink("docs/app%20v1/mods.md", project)).resolves.toEqual(
    open(join(project, "docs", "app v1", "mods.md")),
  );
  await expect(
    resolveFileLink(pathToFileURL(join(project, "main.go")).href, project),
  ).resolves.toEqual(open(join(project, "main.go")));
  await expect(resolveFileLink("docs", project)).resolves.toEqual(open(join(project, "docs")));
});

test("opens existing files outside the project, such as agent output in a temp folder", async () => {
  const status = open(join(outside, "status.json"));
  await expect(resolveFileLink(join(outside, "status.json"), project)).resolves.toEqual(status);
  await expect(resolveFileLink("../outside/status.json", project)).resolves.toEqual(status);
  await expect(resolveFileLink(join(outside, "status.json"), null)).resolves.toEqual(status);
});

test("ignores line numbers and fragments", async () => {
  const main = open(join(project, "main.go"));
  await expect(resolveFileLink("main.go:38", project)).resolves.toEqual(main);
  await expect(resolveFileLink(`${join(project, "main.go")}:38:4`, project)).resolves.toEqual(main);
  await expect(resolveFileLink("main.go#L38", project)).resolves.toEqual(main);
  await expect(resolveFileLink("README.md#setup", project)).resolves.toEqual(
    open(join(project, "README.md")),
  );
});

test("reveals files that would launch an app or run code, including through symlinks", async () => {
  for (const [href, path] of [
    ["Tool.app", join(project, "Tool.app")],
    ["run.command", join(project, "run.command")],
    ["build", join(project, "build")],
    ["notes.md", join(outside, "install.command")],
  ])
    await expect(resolveFileLink(href!, project, "darwin")).resolves.toEqual({
      path,
      action: "reveal",
    });
  await expect(resolveFileLink("README.md", project, "win32")).resolves.toMatchObject({
    action: "open",
  });
});

test("returns null for missing files, and for relative links without a project folder", async () => {
  for (const href of ["missing.md", "", "#setup"])
    await expect(resolveFileLink(href, project)).resolves.toBeNull();
  await expect(resolveFileLink("README.md", null)).resolves.toBeNull();
});

test("looks up a path in a removed folder where its files are now", async () => {
  const gone = join(temp, "gone");
  const moved = [{ from: gone, to: project }];
  const find = (href: string) => resolveFileLink(href, null, process.platform, moved);
  await expect(find(`${join(gone, "main.go")}:38`)).resolves.toEqual(
    open(join(project, "main.go")),
  );
  await expect(find(join(gone, "missing.go"))).resolves.toBeNull();
  await expect(find(`${gone}-other/main.go`)).resolves.toBeNull();
});
