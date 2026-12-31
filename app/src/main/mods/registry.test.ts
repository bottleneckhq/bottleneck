import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type * as FsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClient, type ApiRequest } from "#api";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { bundledMods } from "../../contract/mod/builtin.js";
import type { ModManifest } from "../../contract/mod/index.js";
import { copyableMod, maxModAssetBytes, parseModPackage } from "../../contract/mod/package.js";
import { uuidv7 } from "#schema";
import { standardLayout } from "../../shared/board-layout.js";
import { openDatabase, type Database } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import type { Handlers } from "../ipc/router.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createSettingsService } from "../services/settings.js";
import { createModRegistry } from "./registry.js";
import { createPaneFolders } from "./pane-folders.js";
import { createModTerminals } from "./terminal.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>();
  return { ...fs, rm: vi.fn(fs.rm) };
});

let root: string;
let db: Database;
let settings: ReturnType<typeof createSettingsService>;
let handlers: Handlers;
const shipped = bundledMods.find((item) => item.manifest.id === "bottleneck.code-diff")!;
const personal: ModManifest = {
  ...shipped.manifest,
  id: "personal.example",
  name: "Example",
  operations: ["tasks.list", "settings.get", "settings.update"],
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bottleneck-mods-"));
  db = openDatabase(":memory:");
  migrate(db, migrations);
  settings = createSettingsService(db, getOrCreateDeviceId(db));
  handlers = {
    "settings.get": (input) => ({ setting: settings.get(input) }),
    "settings.update": (input) => ({ setting: settings.update(input) }),
    "tasks.list": () => ({ tasks: [] }),
    "projects.list": () => ({ projects: [] }),
  };
  await mkdir(join(root, "bundled"));
  await mkdir(join(root, "personal"));
  await writeFile(join(root, "bundled/sdk.js"), "// SDK");
  await install("bundled", shipped.manifest);
  await install("personal", personal);
});
afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

async function install(source: string, manifest: ModManifest) {
  const folder = join(root, source, manifest.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(folder, manifest.entry), "document.body.textContent = 'Example';");
  await writeFile(join(folder, manifest.stylesheet!), "body { color: red; }");
}
function registry(
  deleteModData = settings.deleteModData,
  terminals = createModTerminals(
    () => undefined,
    () => tmpdir(),
    createPaneFolders(settings, getOrCreateDeviceId(db)),
  ),
) {
  return createModRegistry({
    bundledRoot: join(root, "bundled"),
    userRoot: join(root, "personal"),
    handlers,
    deleteModData,
    settings,
    deviceId: getOrCreateDeviceId(db),
    terminals,
  });
}
function request(operation: ApiRequest["operation"], input: unknown): ApiRequest {
  return {
    operation,
    input,
    headers: { "x-bottleneck-client-version": "0.0.0", "x-bottleneck-api-version": "1" },
  };
}

test("bundled and personal pages use the same validated asset loader", async () => {
  const result = await registry().list();
  expect(result.errors).toEqual([]);
  expect(result.pages.map((page) => [page.manifest.id, page.bundled, page.enabled])).toEqual([
    ["bottleneck.code-diff", true, true],
    ["personal.example", false, true],
  ]);
  expect(result.sdk).toBe("// SDK");
});

test("only a bundled terminal reopens in its pane's last folder", async () => {
  const terminal = bundledMods.find((item) => item.manifest.id === "bottleneck.terminal")!.manifest;
  await install("bundled", terminal);
  await install("personal", { ...personal, terminal: true });
  const terminals = createModTerminals(
    () => undefined,
    () => tmpdir(),
    createPaneFolders(settings, getOrCreateDeviceId(db)),
  );
  const open = vi.spyOn(terminals, "request").mockReturnValue("session");
  const mods = registry(undefined, terminals);
  await mods.list();
  const request = { action: "open", cols: 80, rows: 24 } as const;
  const frame = randomUUID();
  for (const modId of [terminal.id, personal.id]) {
    await mods.configure({ action: "enable", modId, enabled: true, terminal: true });
    expect(mods.terminal(modId, frame, request, "pane")).toMatchObject({ ok: true });
  }
  expect(open.mock.calls).toEqual([
    [terminal.id, frame, request, "pane"],
    [personal.id, frame, request, undefined],
  ]);
});

test("bundled Terminal starts enabled and stays off once disabled", async () => {
  const { manifest } = bundledMods.find((item) => item.manifest.id === "bottleneck.terminal")!;
  await install("bundled", manifest);
  const mods = registry();
  const modId = manifest.id;
  const frame = randomUUID();
  const invalid = { action: "unknown" };
  const enabled = async (source = mods) =>
    (await source.list()).pages.find((page) => page.manifest.id === modId)?.enabled;
  expect(await enabled()).toBe(true);
  // Reaching request validation shows that access was allowed.
  expect(mods.terminal(modId, frame, invalid)).toMatchObject({ error: { code: "invalid_input" } });

  await mods.configure({ action: "enable", modId, enabled: false, terminal: true });
  expect(await enabled()).toBe(false);
  expect(await enabled(registry())).toBe(false);
  expect(mods.terminal(modId, frame, invalid)).toMatchObject({ error: { code: "forbidden" } });

  await mods.configure({ action: "enable", modId, enabled: true, terminal: true });
  expect(await enabled()).toBe(true);
});

test("Performance is enabled by default, and only mods that declare system metrics can read them", async () => {
  const { manifest } = bundledMods.find((item) => item.manifest.id === "bottleneck.performance")!;
  await install("bundled", manifest);
  const read = vi.fn(() => Promise.reject(new Error("unread")));
  handlers["system.metrics"] = read;
  const mods = registry();
  const { pages } = await mods.list();
  expect(pages.find((page) => page.manifest.id === manifest.id)?.enabled).toBe(true);

  expect(await mods.invoke(personal.id, request("system.metrics", {}))).toMatchObject({
    error: { code: "forbidden" },
  });
  expect(read).not.toHaveBeenCalled();
  await mods.invoke(manifest.id, request("system.metrics", {}));
  expect(read).toHaveBeenCalledOnce();
});

test("Git Visualizer requires an explicit enable before it can use the shell", async () => {
  const { manifest } = bundledMods.find(
    (item) => item.manifest.id === "bottleneck.git-visualizer",
  )!;
  await install("bundled", manifest);
  const mods = registry();
  const modId = manifest.id;
  const frame = randomUUID();
  const invalid = { action: "unknown" };
  const enabled = async () =>
    (await mods.list()).pages.find((page) => page.manifest.id === modId)?.enabled;

  expect(await enabled()).toBe(false);
  expect(mods.terminal(modId, frame, invalid)).toMatchObject({ error: { code: "forbidden" } });

  await mods.configure({ action: "enable", modId, enabled: true, terminal: true });

  expect(await enabled()).toBe(true);
  expect(mods.terminal(modId, frame, invalid)).toMatchObject({ error: { code: "invalid_input" } });
});

test("personal mod shell access starts disabled and a stale Enable action cannot enable a newly declared capability", async () => {
  const mods = registry();
  const modId = personal.id;
  const manifest = { ...personal, terminal: true } as const;
  const open = {
    action: "open",
    projectId: "01a15bc1-f400-7529-9f16-c16b4dcfff07",
    cols: 80,
    rows: 24,
  };
  const frame = randomUUID();
  const enabled = async () =>
    (await mods.list()).pages.find((page) => page.manifest.id === modId)?.enabled;

  expect(await enabled()).toBe(true);
  expect(mods.terminal(modId, frame, open)).toMatchObject({ error: { code: "forbidden" } });
  await install("personal", manifest);
  await expect(
    mods.configure({ action: "enable", modId, enabled: true, terminal: false }),
  ).rejects.toThrow("terminal access changed");
  expect(await enabled()).toBe(false);
  await mods.configure({ action: "enable", modId, enabled: true, terminal: true });
  expect(await enabled()).toBe(true);
  expect(mods.terminal(modId, frame, open)).toMatchObject({
    error: { message: expect.stringContaining("available folder") },
  });

  // Removing the declaration clears the persisted terminal-enabled state.
  await mods.save({ manifest: personal, script: "// regular mod", css: "" }, true);
  expect(await enabled()).toBe(true);
  await mods.save({ manifest, script: "// terminal mod", css: "" }, true);
  expect(await enabled()).toBe(false);
  expect(mods.terminal(modId, frame, open)).toMatchObject({ error: { code: "forbidden" } });
});

test("allowed mod calls use the validated public API; undeclared calls and versions fail", async () => {
  const mods = registry();
  await mods.list();
  await expect(mods.invoke(personal.id, request("tasks.list", {}))).resolves.toEqual({
    ok: true,
    data: { tasks: [] },
  });
  await expect(mods.invoke(personal.id, request("tasks.delete", {}))).resolves.toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  await expect(
    mods.invoke(personal.id, request("tasks.list", { status: "invalid" })),
  ).resolves.toMatchObject({ ok: false, error: { code: "invalid_input" } });
  await expect(
    mods.invoke(personal.id, {
      ...request("tasks.list", {}),
      headers: { "x-bottleneck-api-version": "2", "x-bottleneck-client-version": "0.0.0" },
    }),
  ).resolves.toMatchObject({ ok: false, error: { code: "unsupported_version" } });
  await expect(mods.invoke("missing.mod", request("tasks.list", {}))).resolves.toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
});

test("mods cannot change the board's workflows, even when they declare it", async () => {
  const id = uuidv7();
  const inputs = {
    "board.save": { layout: standardLayout, moves: [] },
    "board.assign": { target: { kind: "project", id }, workflowId: null },
    "board.deleteWorkflow": { id },
  } as const;
  const names = Object.keys(inputs) as (keyof typeof inputs)[];
  await install("personal", { ...personal, operations: ["board.get", ...names] });
  const change = vi.fn();
  handlers = { ...handlers, ...Object.fromEntries(names.map((name) => [name, change])) };
  const mods = registry();
  await mods.list();
  for (const name of names)
    await expect(mods.invoke(personal.id, request(name, inputs[name]))).resolves.toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  expect(change).not.toHaveBeenCalled();
});

test("mod storage cannot read or overwrite core settings or another mod's keys", async () => {
  const mods = registry();
  await mods.list();
  const identity = { scope: "app", projectId: null, key: "execution.limits" } as const;
  settings.update({ ...identity, value: { global: 2, perProject: 1 } });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (message) => {
      const result = await mods.invoke(personal.id, message);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  });
  expect((await client.call("settings.get", identity)).setting).toBeNull();
  await client.call("settings.update", { ...identity, value: "mod-owned" });
  expect(settings.get(identity)?.value).toEqual({ global: 2, perProject: 1 });
  expect(settings.get({ ...identity, key: "mod.personal.example:execution.limits" })?.value).toBe(
    "mod-owned",
  );
  for (const input of [
    { ...identity, key: "../ui.mods" },
    { ...identity, scope: "project" },
    null,
  ]) {
    expect(await mods.invoke(personal.id, request("settings.get", input))).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
  }
});

test("mod IDs and storage keys have an unambiguous namespace boundary", async () => {
  const child = { ...personal, id: "personal.example.child" };
  await install("personal", child);
  const mods = registry();
  await mods.list();
  const identity = { scope: "app", projectId: null };
  await mods.invoke(
    personal.id,
    request("settings.update", { ...identity, key: "child.selection", value: "parent" }),
  );
  expect(
    await mods.invoke(child.id, request("settings.get", { ...identity, key: "selection" })),
  ).toEqual({ ok: true, data: { setting: null } });
});

test("disabling a mod blocks calls immediately and retains its stored data", async () => {
  const mods = registry();
  await mods.list();
  settings.update({
    scope: "app",
    projectId: null,
    key: "ui.mods",
    value: { disabledIds: [personal.id] },
  });
  expect(await mods.invoke(personal.id, request("tasks.list", {}))).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  expect((await mods.list()).pages.find((page) => page.manifest.id === personal.id)?.enabled).toBe(
    false,
  );
  expect(await mods.invoke("bottleneck.code-diff", request("projects.list", {}))).toMatchObject({
    ok: true,
  });
});

test("pages follow the saved order, with unordered pages after it", async () => {
  await install("personal", { ...personal, id: "personal.second" });
  const mods = registry();
  const ids = async () => (await mods.list()).pages.map((page) => page.manifest.id);
  expect(await ids()).toEqual(["bottleneck.code-diff", personal.id, "personal.second"]);
  settings.update({
    scope: "app",
    projectId: null,
    key: "ui.mods",
    value: { order: ["personal.second", "missing.mod", "bottleneck.code-diff"] },
  });
  expect(await ids()).toEqual(["personal.second", "bottleneck.code-diff", personal.id]);
});

test("invalid assets, unsupported manifests, and duplicate IDs do not break other pages", async () => {
  await install("personal", { ...personal, id: "personal.invalid", entry: "../escape.js" });
  await install("personal", { ...personal, id: "personal.unsupported", modApiVersion: 2 as 1 });
  await install("personal", shipped.manifest);
  const result = await registry().list();
  expect(result.errors).toHaveLength(3);
  expect(result.pages.map((page) => page.manifest.id)).toEqual([
    "bottleneck.code-diff",
    "personal.example",
  ]);
});

test("symlinked assets cannot escape the mod folder", async () => {
  const entry = join(root, "personal", personal.id, personal.entry);
  await rm(entry);
  await writeFile(join(root, "outside.js"), "private data");
  await symlink(join(root, "outside.js"), entry);
  const result = await registry().list();
  expect(result.pages).toHaveLength(1);
  expect(result.errors[0]).toContain("Asset leaves the mod folder");
});

test("removed mods lose API access on refresh", async () => {
  const mods = registry();
  await mods.list();
  await rm(join(root, "personal", personal.id), { recursive: true });
  await mods.list();
  expect(await mods.invoke(personal.id, request("tasks.list", {}))).toMatchObject({ ok: false });
});

test("copy/paste installs a complete mod and immediately allows its declared operations", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  const pasted = parseModPackage(
    copyableMod({
      ...original,
      manifest: { ...original.manifest, id: "personal.pasted", name: "Pasted" },
    }),
  );
  await mods.save(pasted, false);
  const installed = (await mods.list()).pages.find(
    (page) => page.manifest.id === pasted.manifest.id,
  )!;
  expect(copyableMod(installed)).toBe(copyableMod(pasted));
  expect(installed).toMatchObject({ enabled: true, bundled: false });
  expect(await mods.invoke(pasted.manifest.id, request("tasks.list", {}))).toMatchObject({
    ok: true,
  });
  expect(await readdir(join(root, "personal"))).not.toContainEqual(
    expect.stringMatching(/^\.install-/),
  );
});

test("replacement is explicit, reloads edited assets, and preserves settings and source files", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  const identity = { scope: "app", projectId: null, key: `mod.${personal.id}:selected` } as const;
  settings.update({ ...identity, value: ["keep"] });
  await writeFile(join(root, "personal", personal.id, "README.md"), "User source notes");
  const edited = {
    ...original,
    script: "document.body.textContent = 'Edited';",
    css: "body { color: blue; }",
  };
  await expect(mods.save(edited, false)).rejects.toThrow("already installed");
  expect((await mods.list()).pages.find((page) => !page.bundled)?.script).toBe(original.script);
  await mods.save(edited, true);
  expect((await mods.list()).pages.find((page) => !page.bundled)).toMatchObject({
    script: edited.script,
    css: edited.css,
  });
  expect(settings.get(identity)?.value).toEqual(["keep"]);
  expect(await readFile(join(root, "personal", personal.id, "README.md"), "utf8")).toBe(
    "User source notes",
  );
});

test("editing finds personal mods whose folder name differs from their ID", async () => {
  await rename(join(root, "personal", personal.id), join(root, "personal", "friends-mod"));
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  await mods.save({ ...original, script: "// edited" }, true);
  expect(await readdir(join(root, "personal"))).toEqual(["friends-mod"]);
  expect((await mods.list()).pages.find((page) => !page.bundled)?.script).toBe("// edited");
});

test("invalid packages and reserved IDs leave the installed assets unchanged", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  for (const mod of [
    { ...original, manifest: { ...original.manifest, entry: "../escape.js" } },
    { ...original, manifest: { ...original.manifest, stylesheet: "../escape.css" } },
    { ...original, manifest: { ...original.manifest, id: "../escape" } },
    { ...original, manifest: { ...original.manifest, operations: ["unknown.operation"] } },
    { ...original, script: "x".repeat(maxModAssetBytes + 1) },
    { ...original, script: "😀".repeat(maxModAssetBytes / 4 + 1) },
    { ...original, manifest: shipped.manifest },
  ]) {
    await expect(mods.save(mod, true)).rejects.toThrow();
  }
  await expect(mods.save(original, "yes")).rejects.toThrow("boolean");
  expect(copyableMod((await mods.list()).pages.find((page) => !page.bundled)!)).toBe(
    copyableMod(original),
  );
});

test("save cannot follow a destination symlink or overwrite an unrelated invalid folder", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  await mkdir(join(root, "outside"));
  await writeFile(join(root, "outside", "keep.js"), "private source");
  await symlink(join(root, "outside"), join(root, "personal", "personal.symlink"));
  await expect(
    mods.save({ ...original, manifest: { ...personal, id: "personal.symlink" } }, true),
  ).rejects.toThrow("valid installed");
  expect(await readFile(join(root, "outside", "keep.js"), "utf8")).toBe("private source");
  await mkdir(join(root, "personal", "personal.invalid"));
  await expect(
    mods.save({ ...original, manifest: { ...personal, id: "personal.invalid" } }, true),
  ).rejects.toThrow("valid installed");
});

test("simultaneous installs of one ID require explicit replacement", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  const mod = { ...original, manifest: { ...personal, id: "personal.concurrent" } };
  const results = await Promise.allSettled([mods.save(mod, false), mods.save(mod, false)]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
  expect(
    (await mods.list()).pages.filter((page) => page.manifest.id === mod.manifest.id),
  ).toHaveLength(1);
});

test("a staging failure leaves the installed mod and other files untouched", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  const collision = join(root, "personal", personal.id, "source.js");
  await mkdir(collision);
  await writeFile(join(collision, "keep.txt"), "Keep this source");
  await expect(
    mods.save({ ...original, manifest: { ...personal, entry: "source.js" } }, true),
  ).rejects.toThrow();
  expect(copyableMod((await mods.list()).pages.find((page) => !page.bundled)!)).toBe(
    copyableMod(original),
  );
  expect(await readFile(join(collision, "keep.txt"), "utf8")).toBe("Keep this source");
  expect(await readdir(join(root, "personal"))).toEqual([personal.id]);
});

test("new asset names replace staged symlinks without writing through them", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  const outside = join(root, "private.js");
  await writeFile(outside, "Private code");
  await symlink(outside, join(root, "personal", personal.id, "new.js"));
  await mods.save(
    { ...original, manifest: { ...personal, entry: "new.js" }, script: "// edited" },
    true,
  );
  expect(await readFile(outside, "utf8")).toBe("Private code");
  expect((await mods.list()).pages.find((page) => !page.bundled)?.script).toBe("// edited");
});

test.each([true, false])(
  "deleting an enabled=%s mod clears its files, data and disabled state",
  async (enabled) => {
    const mods = registry();
    const original = (await mods.list()).pages.find((page) => !page.bundled)!;
    const identity = { scope: "app", projectId: null } as const;
    const ownKey = `mod.${personal.id}:selection`;
    const own = settings.update({ ...identity, key: ownKey, value: { secret: "remove" } });
    const old = settings.update({
      ...identity,
      key: `mod.${personal.id}:old`,
      value: "old secret",
    });
    db.prepare("UPDATE settings SET extra = ?, updated_at = ?, deleted_at = ? WHERE id = ?").run(
      '{"unknown":"remove too"}',
      Date.now() + 10_000,
      1,
      old.id,
    );
    const childKey = `mod.${personal.id}.child:selection`;
    settings.update({ ...identity, key: childKey, value: "keep child" });
    settings.update({ ...identity, key: "execution.limits", value: { global: 2 } });
    settings.update({
      ...identity,
      key: "ui.mods",
      value: {
        disabledIds: enabled ? ["bottleneck.code-diff"] : [personal.id, "bottleneck.code-diff"],
        order: [personal.id, "bottleneck.code-diff"],
        other: "keep",
      },
    });
    const folder = join(root, "personal", "my-source");
    await rename(join(root, "personal", personal.id), folder);
    await mkdir(join(folder, "src"));
    await writeFile(join(folder, "src/source.ts"), "user source");
    await writeFile(join(root, "keep.txt"), "outside data");
    await symlink(join(root, "keep.txt"), join(folder, "external.txt"));
    const previousLog = db
      .prepare("SELECT COUNT(*) AS count FROM change_log WHERE entity_id = ?")
      .get(own.id)!["count"] as number;

    await mods.delete(personal.id);
    expect(await readdir(join(root, "personal"))).toEqual([]);
    expect(await readFile(join(root, "keep.txt"), "utf8")).toBe("outside data");
    expect((await registry().list()).pages.map((page) => page.manifest.id)).toEqual([
      "bottleneck.code-diff",
    ]);
    expect(
      await mods.invoke(
        personal.id,
        request("settings.update", { ...identity, key: "selection", value: "stale" }),
      ),
    ).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(settings.get({ ...identity, key: ownKey })).toBeNull();
    for (const id of [own.id, old.id]) {
      const row = db.prepare("SELECT * FROM settings WHERE id = ?").get(id)!;
      expect(row["value"]).toBe("null");
      expect(row["extra"]).toBe("{}");
      expect(row["deleted_at"]).toBe(row["updated_at"]);
      expect(row["deleted_at"]).toBeGreaterThan(own.updatedAt);
    }
    expect(
      db.prepare("SELECT COUNT(*) AS count FROM change_log WHERE entity_id = ?").get(own.id)![
        "count"
      ],
    ).toBe(previousLog + 1);
    expect(settings.get({ ...identity, key: childKey })?.value).toBe("keep child");
    expect(settings.get({ ...identity, key: "execution.limits" })?.value).toEqual({ global: 2 });
    expect(settings.get({ ...identity, key: "ui.mods" })?.value).toEqual({
      disabledIds: ["bottleneck.code-diff"],
      order: ["bottleneck.code-diff"],
      inNewPanes: {},
      other: "keep",
    });
    await mods.save(original, false);
    expect((await mods.list()).pages.find((page) => !page.bundled)?.enabled).toBe(true);
    expect(
      await mods.invoke(personal.id, request("settings.get", { ...identity, key: "selection" })),
    ).toEqual({ ok: true, data: { setting: null } });
  },
);

test("invalid, missing, bundled and symlinked deletion targets leave files alone", async () => {
  const mods = registry();
  await mods.list();
  for (const id of [null, {}, "../personal.example", "missing.mod", shipped.manifest.id])
    await expect(mods.delete(id)).rejects.toThrow();
  const outside = join(root, "outside");
  await rename(join(root, "personal", personal.id), outside);
  await symlink(outside, join(root, "personal", personal.id));
  await expect(mods.delete(personal.id)).rejects.toThrow("not found");
  expect(await readFile(join(outside, "manifest.json"), "utf8")).toContain(personal.id);
  expect(
    await readFile(join(root, "bundled", shipped.manifest.id, "manifest.json"), "utf8"),
  ).toContain(shipped.manifest.id);
});

test("database failure rolls back cleanup and restores the complete folder", async () => {
  const identity = { scope: "app", projectId: null, key: `mod.${personal.id}:secret` } as const;
  settings.update({ ...identity, value: "keep on failure" });
  const disabledIdentity = { ...identity, key: "ui.mods" };
  settings.update({ ...disabledIdentity, value: { disabledIds: [personal.id] } });
  // The app lists mods at startup, which records the ones already installed.
  await registry().list();
  const before = settings.get(disabledIdentity)?.value;
  db.exec(
    "CREATE TRIGGER fail_cleanup BEFORE INSERT ON change_log WHEN NEW.entity_id IN (SELECT id FROM settings WHERE key = 'ui.mods') BEGIN SELECT RAISE(ABORT, 'Disk unavailable'); END;",
  );
  const mods = registry();
  await expect(mods.delete(personal.id)).rejects.toThrow("Disk unavailable");
  expect(settings.get(identity)?.value).toBe("keep on failure");
  expect(settings.get(disabledIdentity)?.value).toEqual(before);
  expect(await readdir(join(root, "personal"))).toEqual([personal.id]);
  expect((await mods.list()).pages.find((page) => !page.bundled)?.enabled).toBe(false);
  db.exec("DROP TRIGGER fail_cleanup");
  await mods.delete(personal.id);
  expect(settings.get(identity)).toBeNull();
});

test("an interruption before staging can be retried without leaving source files", async () => {
  const mods = registry();
  const mod = (await mods.list()).pages.find((page) => !page.bundled)!;
  const stage = join(root, "personal", `.delete-${personal.id}`);
  await mkdir(stage);
  await writeFile(join(stage, "deletion.json"), JSON.stringify({ folder: personal.id, mod }));
  const restarted = registry();
  expect((await restarted.list()).pages.find((page) => !page.bundled)?.enabled).toBe(false);
  await restarted.delete(personal.id);
  expect(await readdir(join(root, "personal"))).toEqual([]);
});

test("retry never follows a staged source symlink outside the mods folder", async () => {
  const mods = registry();
  const mod = (await mods.list()).pages.find((page) => !page.bundled)!;
  const stage = join(root, "personal", `.delete-${personal.id}`);
  const outside = join(root, "outside");
  await rename(join(root, "personal", personal.id), outside);
  await mkdir(stage);
  await writeFile(join(stage, "deletion.json"), JSON.stringify({ folder: personal.id, mod }));
  await symlink(outside, join(stage, "source"));
  const identity = { scope: "app", projectId: null, key: `mod.${personal.id}:secret` } as const;
  settings.update({ ...identity, value: "keep" });
  await expect(registry().delete(personal.id)).rejects.toThrow("valid personal mod folder");
  expect(settings.get(identity)?.value).toBe("keep");
  expect(await readFile(join(outside, "manifest.json"), "utf8")).toContain(personal.id);
});

test("partial source cleanup stays visible, blocked and retryable after restart", async () => {
  const identity = { scope: "app", projectId: null, key: `mod.${personal.id}:secret` } as const;
  settings.update({ ...identity, value: "remove" });
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  vi.mocked(rm).mockImplementationOnce(async (path) => {
    await rm(join(String(path), "manifest.json"));
    throw new Error("Source cleanup failed");
  });
  await expect(mods.delete(personal.id)).rejects.toThrow("Source cleanup failed");
  expect(settings.get(identity)).toBeNull();
  expect(await mods.invoke(personal.id, request("tasks.list", {}))).toMatchObject({ ok: false });
  const restarted = registry();
  const catalog = await restarted.list();
  expect(catalog.pages.find((page) => !page.bundled)).toMatchObject({
    enabled: false,
    script: original.script,
  });
  expect(catalog.errors.join(" ")).toContain("Delete this mod again");
  expect(await restarted.invoke(personal.id, request("tasks.list", {}))).toMatchObject({
    ok: false,
  });
  await expect(restarted.save(original, true)).rejects.toThrow("Finish deleting");
  await restarted.delete(personal.id);
  expect(await readdir(join(root, "personal"))).toEqual([]);
  expect((await restarted.list()).errors).toEqual([]);
});

test("deletion waits for accepted storage writes and blocks new calls", async () => {
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  handlers["settings.update"] = async (input) => {
    started();
    await gate;
    return { setting: settings.update(input) };
  };
  const mods = registry();
  await mods.list();
  const identity = { scope: "app", projectId: null, key: "secret" } as const;
  const write = mods.invoke(
    personal.id,
    request("settings.update", { ...identity, value: "pending" }),
  );
  await entered;
  const deleted = mods.delete(personal.id);
  await Promise.resolve();
  expect(await mods.invoke(personal.id, request("tasks.list", {}))).toMatchObject({ ok: false });
  release();
  await Promise.all([write, deleted]);
  expect(settings.get({ ...identity, key: `mod.${personal.id}:secret` })).toBeNull();
});

test("save and delete serialize, and a later reinstall starts clean", async () => {
  const mods = registry();
  const original = (await mods.list()).pages.find((page) => !page.bundled)!;
  await Promise.all([
    mods.save({ ...original, script: "// updated" }, true),
    mods.delete(personal.id),
  ]);
  expect((await mods.list()).pages.some((page) => !page.bundled)).toBe(false);
  await Promise.all([
    mods.save(original, false),
    mods.delete(personal.id),
    mods.save(original, false),
  ]);
  expect((await mods.list()).pages.find((page) => !page.bundled)?.script).toBe(original.script);
});

test("new panes list bundled mods and earlier installs, but not newly added personal mods", async () => {
  const added = { ...personal, id: "personal.added" };
  const listed = async (source = registry()) =>
    Object.fromEntries(
      (await source.list()).pages.map((page) => [page.manifest.id, page.inNewPanes]),
    );
  expect(await listed()).toEqual({ [shipped.manifest.id]: true, [personal.id]: true });

  const mods = registry();
  await mods.save({ manifest: added, script: "// added", css: "" }, false);
  await install("personal", { ...personal, id: "personal.copied" });
  expect(await listed()).toEqual({
    [shipped.manifest.id]: true,
    [personal.id]: true,
    [added.id]: false,
    "personal.copied": false,
  });

  const show = (modId: string, shown: boolean) =>
    mods.configure({ action: "newPanes", modId, shown });
  await show(added.id, true);
  await show(shipped.manifest.id, false);
  expect(await listed()).toMatchObject({ [shipped.manifest.id]: false, [added.id]: true });
  // Hiding a mod from new panes leaves it running.
  expect((await mods.list()).pages.every((page) => page.enabled)).toBe(true);
  await mods.save({ manifest: added, script: "// replaced", css: "" }, true);
  expect(await listed()).toMatchObject({ [added.id]: true });
  await expect(show("missing.mod", true)).rejects.toThrow("unavailable");

  await mods.delete(added.id);
  await mods.save({ manifest: added, script: "// added again", css: "" }, false);
  expect(await listed()).toMatchObject({ [added.id]: false });
});

test("built-in panes are listed by default, and can be hidden and ordered among mods", async () => {
  const mods = registry();
  const files = async () =>
    (await mods.list()).shellPanes.find(({ kind }) => kind === "files")?.inNewPanes;
  expect((await mods.list()).shellPanes.every(({ inNewPanes }) => inNewPanes)).toBe(true);
  await mods.configure({ action: "newPanes", modId: "pane:files", shown: false });
  expect(await files()).toBe(false);
  // Recording a built-in pane keeps the choices for mods installed earlier.
  expect((await mods.list()).pages.every(({ inNewPanes }) => inNewPanes)).toBe(true);

  const order = ["pane:files", shipped.manifest.id, "pane:task"];
  await mods.configure({ action: "reorder", ids: order });
  expect((await mods.list()).order).toEqual(order);
  await expect(
    mods.configure({ action: "newPanes", modId: "pane:epic", shown: false }),
  ).rejects.toThrow("unavailable");
});
