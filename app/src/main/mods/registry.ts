import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import type { ApiRequest } from "#api";
import type { Setting } from "#schema";
import { z } from "zod";

import { bundledMods } from "../../contract/mod/builtin.js";
import {
  disabledModIds,
  modManifestSchema,
  modSettingsRequestSchema,
  modOrder,
  modsSettingKey,
  newPaneMods,
  shellPaneId,
  shellPaneKinds,
  sortPaneEntries,
  terminalEnabledModIds,
  type ModCatalog,
  type ModManifest,
} from "../../contract/mod/index.js";
import type { InvokeResult } from "../../shared/ipc.js";
import {
  maxModAssetBytes,
  maxModPackageChars,
  modPackageSchema,
  type ModPackage,
} from "../../contract/mod/package.js";
import { terminalRequestSchema } from "../../contract/mod/terminal.js";
import { handleInvoke, type Handlers } from "../ipc/router.js";
import type { SettingsService } from "../services/settings.js";
import type { createModTerminals } from "./terminal.js";

const settingsIdentity = { scope: "app", projectId: null, key: modsSettingKey } as const;

async function readAsset(root: string, name: string, maxBytes = maxModAssetBytes): Promise<string> {
  const base = await realpath(root);
  const path = await realpath(join(base, name));
  const child = relative(base, path);
  if (!child || child.startsWith("..") || isAbsolute(child))
    throw new Error("Asset leaves the mod folder");
  const info = await stat(path);
  if (!info.isFile() || info.size > maxBytes)
    throw new Error("Mod asset is not a file or exceeds 4 MiB");
  return readFile(path, "utf8");
}

export function createModRegistry(options: {
  bundledRoot: string;
  userRoot: string;
  handlers: Handlers;
  deleteModData: (modId: string) => void;
  settings: Pick<SettingsService, "get" | "update">;
  deviceId: string;
  terminals: ReturnType<typeof createModTerminals>;
}) {
  let manifests = new Map<string, { manifest: ModManifest; bundled: boolean; folder: string }>();
  let pendingChange = Promise.resolve();
  const deleting = new Set<string>();
  const active = new Map<string, Set<Promise<InvokeResult>>>();
  let stagedDeletes = new Map<string, { folder: string; mod: ModPackage }>();

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const result = pendingChange.then(work);
    pendingChange = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function modsSetting(): Extract<Setting["value"], Record<string, unknown>> {
    const value = options.settings.get(settingsIdentity)?.value;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  }

  /** The bundled Terminal is the only mod with shell access enabled by default. */
  function isEnabled(
    { manifest, bundled }: { manifest: ModManifest; bundled: boolean },
    setting: ReturnType<typeof modsSetting>,
  ) {
    return (
      !disabledModIds(setting).includes(manifest.id) &&
      (!manifest.terminal ||
        (bundled && manifest.id === "bottleneck.terminal") ||
        terminalEnabledModIds(setting, options.deviceId).includes(manifest.id))
    );
  }

  async function scan(): Promise<ModCatalog> {
    const pages: ModCatalog["pages"] = [];
    const errors: string[] = [];
    const next = new Map<string, { manifest: ModManifest; bundled: boolean; folder: string }>();
    const staged = new Map<string, { folder: string; mod: ModPackage }>();
    let personalRead = true;
    for (const [root, bundled] of [
      [options.bundledRoot, true],
      [options.userRoot, false],
    ] as const) {
      let folders;
      try {
        folders = await readdir(root, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          errors.push("Could not read the mods directory.");
          if (!bundled) personalRead = false;
        }
        continue;
      }
      for (const folder of folders.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!bundled && folder.isDirectory() && folder.name.startsWith(".delete-")) {
          try {
            const metadata = JSON.parse(
              await readAsset(join(root, folder.name), "deletion.json", maxModPackageChars),
            );
            const mod = modPackageSchema.parse(metadata.mod);
            if (
              folder.name !== `.delete-${mod.manifest.id}` ||
              bundledMods.some((item) => item.manifest.id === mod.manifest.id) ||
              typeof metadata.folder !== "string" ||
              !metadata.folder ||
              metadata.folder.startsWith(".") ||
              /[\\/]/.test(metadata.folder)
            )
              throw new Error("Invalid deletion metadata");
            staged.set(mod.manifest.id, { folder: metadata.folder, mod });
          } catch {
            errors.push(`${folder.name}: Could not recover an interrupted mod deletion.`);
          }
          continue;
        }
        if (!folder.isDirectory() || folder.name.startsWith(".")) continue;
        try {
          const path = join(root, folder.name);
          const manifest = modManifestSchema.parse(
            JSON.parse(await readAsset(path, "manifest.json")),
          );
          const shipped = bundledMods.find((item) => item.manifest.id === manifest.id);
          if (next.has(manifest.id) || (!bundled && shipped))
            throw new Error("Duplicate or reserved mod id");
          if (
            bundled &&
            (!shipped || JSON.stringify(manifest) !== JSON.stringify(shipped.manifest))
          )
            throw new Error("Bundled manifest does not match the app");
          const script = await readAsset(path, manifest.entry);
          const css = manifest.stylesheet ? await readAsset(path, manifest.stylesheet) : "";
          next.set(manifest.id, { manifest, bundled, folder: folder.name });
          pages.push({
            manifest,
            script,
            css,
            bundled,
            enabled: false,
            inNewPanes: false,
          });
        } catch (error) {
          errors.push(
            `${folder.name}: ${error instanceof Error ? error.message : "Could not load mod"}`,
          );
        }
      }
    }
    // Keep interrupted deletions visible and retryable, without running their code.
    for (const [id, item] of staged) {
      const index = pages.findIndex((page) => page.manifest.id === id);
      if (index !== -1) pages.splice(index, 1);
      pages.push({ ...item.mod, bundled: false, enabled: false, inNewPanes: false });
      next.delete(id);
      errors.push(
        `${item.mod.manifest.name}: Deletion incomplete. Delete this mod again to finish cleanup.`,
      );
    }
    const sdk = await readAsset(options.bundledRoot, "sdk.js");
    const setting = modsSetting();
    const terminalIds = terminalEnabledModIds(setting, options.deviceId);
    const installed = terminalIds.filter((id) => next.get(id)?.manifest.terminal);
    // New panes list bundled mods by default and personal mods only once the user turns them
    // on. The first scan records the personal mods already installed, so those stay listed.
    const chosen = newPaneMods(setting);
    const inNewPanes =
      chosen ??
      Object.fromEntries(
        pages
          .filter((page) => !page.bundled && next.has(page.manifest.id))
          .map((page) => [page.manifest.id, true]),
      );
    const record = !chosen && personalRead;
    if (record || installed.length !== terminalIds.length)
      options.settings.update({
        ...settingsIdentity,
        value: {
          ...setting,
          ...(installed.length !== terminalIds.length && { terminalEnabledIds: installed }),
          ...(record && { inNewPanes }),
        },
      });
    const running = new Set<string>();
    for (const page of pages) {
      page.enabled =
        !deleting.has(page.manifest.id) && next.has(page.manifest.id) && isEnabled(page, setting);
      if (page.enabled && page.manifest.terminal) running.add(page.manifest.id);
      page.inNewPanes = inNewPanes[page.manifest.id] ?? page.bundled;
    }
    options.terminals.retainMods(running);
    manifests = next;
    stagedDeletes = staged;
    const order = modOrder(setting);
    const shellPanes = shellPaneKinds.map((kind) => ({
      kind,
      inNewPanes: inNewPanes[shellPaneId(kind)] ?? true,
    }));
    return { pages: sortPaneEntries(pages, order), shellPanes, order, sdk, errors };
  }

  function list(): Promise<ModCatalog> {
    return serialize(scan);
  }

  function configure(value: unknown): Promise<void> {
    return serialize(async () => {
      const request = modSettingsRequestSchema.parse(value);
      if (request.action === "reorder") {
        options.settings.update({
          ...settingsIdentity,
          value: { ...modsSetting(), order: request.ids },
        });
        return;
      }
      if (request.action === "newPanes") {
        // Scanning first records the mods installed earlier, so this can't drop them.
        await scan();
        const builtIn = shellPaneKinds.some((kind) => shellPaneId(kind) === request.modId);
        if (!builtIn && !manifests.has(request.modId)) throw new Error("Mod is unavailable.");
        const setting = modsSetting();
        options.settings.update({
          ...settingsIdentity,
          value: {
            ...setting,
            inNewPanes: { ...newPaneMods(setting), [request.modId]: request.shown },
          },
        });
        return;
      }
      const { modId, enabled } = request;
      // Recheck the file before enabling. Disabling must work even if the assets fail to reload.
      if (enabled) await scan();
      const manifest = manifests.get(modId)?.manifest;
      if (!manifest) throw new Error("Mod is unavailable.");
      if (enabled && request.terminal !== Boolean(manifest.terminal))
        throw new Error(
          "This mod’s terminal access changed. Refresh and review it before enabling.",
        );
      const setting = modsSetting();
      const disabledIds = disabledModIds(setting).filter((id) => id !== modId);
      const terminalEnabledIds = terminalEnabledModIds(setting, options.deviceId).filter(
        (id) => id !== modId,
      );
      if (!enabled) disabledIds.push(modId);
      if (enabled && manifest.terminal) terminalEnabledIds.push(modId);
      options.settings.update({
        ...settingsIdentity,
        value: {
          ...setting,
          disabledIds,
          terminalDeviceId: options.deviceId,
          terminalEnabledIds,
        },
      });
      if (!enabled) options.terminals.closeMod(modId);
    });
  }

  function terminal(modId: string, frame: unknown, value: unknown, paneId?: unknown): InvokeResult {
    const owner = z.uuid().parse(frame);
    const pane = z.string().min(1).max(100).optional().parse(paneId);
    const mod = manifests.get(modId);
    if (!mod?.manifest.terminal || deleting.has(modId) || !isEnabled(mod, modsSetting()))
      return {
        ok: false,
        error: { code: "forbidden", message: "Enable this mod with terminal access in Settings." },
      };
    const parsed = terminalRequestSchema.safeParse(value);
    if (!parsed.success)
      return { ok: false, error: { code: "invalid_input", message: "Invalid terminal request." } };
    try {
      // Personal mods may run commands on opening, so theirs always start where the SDK says.
      const remembered = mod.bundled ? pane : undefined;
      return { ok: true, data: options.terminals.request(modId, owner, parsed.data, remembered) };
    } catch (error) {
      return {
        ok: false,
        error: {
          code: "internal",
          message: error instanceof Error ? error.message : "Terminal request failed.",
        },
      };
    }
  }

  function save(value: unknown, replace: unknown): Promise<void> {
    return serialize(async () => {
      const mod = modPackageSchema.parse(value);
      if (typeof replace !== "boolean") throw new Error("Replace must be a boolean");
      if (bundledMods.some((item) => item.manifest.id === mod.manifest.id))
        throw new Error("Bundled mod IDs are reserved. Use a personal mod ID instead.");
      await scan();
      if (stagedDeletes.has(mod.manifest.id))
        throw new Error("Finish deleting this mod before installing it again.");
      const existing = manifests.get(mod.manifest.id);
      if (existing && !replace)
        throw new Error("This mod is already installed. Choose Replace to overwrite it.");
      await mkdir(options.userRoot, { recursive: true });
      const root = await realpath(options.userRoot);
      const target = join(root, existing?.folder ?? mod.manifest.id);
      // Never follow a symlink or overwrite a folder whose identity was not validated.
      const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return null;
      });
      if (info && (!existing || !info.isDirectory() || info.isSymbolicLink()))
        throw new Error("The destination is not a valid installed personal mod folder.");
      const staged = await mkdtemp(join(root, ".install-"));
      const backup = `${staged}-previous`;
      let movedPrevious = false;
      try {
        // Keep source files and other user-authored files alongside the runtime assets.
        if (info) await cp(target, staged, { recursive: true, dereference: false });
        for (const name of ["manifest.json", mod.manifest.entry, mod.manifest.stylesheet]) {
          if (name) await rm(join(staged, name), { force: true });
        }
        await writeFile(join(staged, mod.manifest.entry), mod.script);
        if (mod.manifest.stylesheet)
          await writeFile(join(staged, mod.manifest.stylesheet), mod.css);
        await writeFile(join(staged, "manifest.json"), JSON.stringify(mod.manifest));
        if (info) {
          await rename(target, backup);
          movedPrevious = true;
        }
        try {
          await rename(staged, target);
        } catch (error) {
          if (movedPrevious) await rename(backup, target);
          throw error;
        }
      } finally {
        await rm(staged, { recursive: true, force: true });
      }
      // Installation has succeeded; an undeletable hidden backup is harmless.
      if (movedPrevious) await rm(backup, { recursive: true, force: true }).catch(console.error);
      await scan();
    });
  }

  function deleteMod(value: unknown): Promise<void> {
    return serialize(async () => {
      const id = modManifestSchema.shape.id.parse(value);
      if (bundledMods.some((item) => item.manifest.id === id))
        throw new Error("Bundled mods cannot be deleted. Disable the mod instead.");
      deleting.add(id);
      options.terminals.closeMod(id);
      try {
        await Promise.allSettled([...(active.get(id) ?? [])]);
        const catalog = await scan();
        const pending = stagedDeletes.get(id);
        const entry = manifests.get(id);
        if (!pending && (!entry || entry.bundled)) throw new Error("Personal mod not found.");
        const root = await realpath(options.userRoot);
        const folder = pending?.folder ?? entry!.folder;
        const target = join(root, folder);
        const stage = join(root, `.delete-${id}`);
        const source = join(stage, "source");
        const validateFolder = async (path: string) => {
          const info = await lstat(path);
          if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(path)) !== path)
            throw new Error("The destination is not a valid personal mod folder.");
        };
        if (!pending) {
          await validateFolder(target);
          // Recheck identity after scanning; external editors may have changed the folder.
          const manifest = modManifestSchema.parse(
            JSON.parse(await readAsset(target, "manifest.json")),
          );
          if (manifest.id !== id) throw new Error("The mod folder changed. Refresh and try again.");
          await mkdir(stage);
          try {
            const page = catalog.pages.find((item) => item.manifest.id === id)!;
            await writeFile(
              join(stage, "deletion.json"),
              JSON.stringify({ folder, mod: modPackageSchema.parse(page) }),
            );
          } catch (error) {
            await rm(stage, { recursive: true, force: true });
            throw error;
          }
        } else {
          await validateFolder(stage);
        }
        const sourceExists = await lstat(source).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return null;
        });
        if (sourceExists) await validateFolder(source);
        else {
          // A crash may have happened after writing metadata but before staging the folder.
          const targetExists = await lstat(target).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return null;
          });
          if (targetExists) {
            await validateFolder(target);
            const manifest = modManifestSchema.parse(
              JSON.parse(await readAsset(target, "manifest.json")),
            );
            if (manifest.id !== id)
              throw new Error("The mod folder changed. Refresh and try again.");
            await rename(target, source);
          }
        }
        manifests.delete(id);
        try {
          options.deleteModData(id);
        } catch (error) {
          // A first attempt still has a complete folder. A retry may already be partial.
          if (!pending) {
            await rename(source, target);
            await rm(stage, { recursive: true, force: true });
            await scan();
          }
          throw error;
        }
        // Keep metadata until source removal succeeds, so partial failures survive restart.
        await rm(source, { recursive: true, force: true });
        await rm(stage, { recursive: true, force: true });
        manifests.delete(id);
        stagedDeletes.delete(id);
      } finally {
        deleting.delete(id);
      }
    });
  }

  async function invokeRequest(modId: unknown, request: unknown): Promise<InvokeResult> {
    const fail = (message: string): InvokeResult => ({
      ok: false,
      error: { code: "forbidden", message },
    });
    const entry = typeof modId === "string" ? manifests.get(modId) : undefined;
    if (!entry || deleting.has(modId as string) || !isEnabled(entry, modsSetting()))
      return fail("Mod is unavailable or disabled");
    if (typeof request !== "object" || request === null) return fail("Malformed mod request");
    const candidate = request as ApiRequest;
    if (!entry.manifest.operations.includes(candidate.operation))
      return fail("Operation is not declared by this mod");
    // Column rules can start agents by themselves, so only the user chooses them.
    if (["board.save", "board.assign", "board.deleteWorkflow"].includes(candidate.operation))
      return fail("Mods cannot change the board's workflows");
    let scoped = request;
    if (candidate.operation === "settings.get" || candidate.operation === "settings.update") {
      const input = candidate.input as Record<string, unknown> | null;
      if (
        !input ||
        input["scope"] !== "app" ||
        input["projectId"] !== null ||
        typeof input["key"] !== "string" ||
        !/^[a-zA-Z0-9_.-]{1,100}$/.test(input["key"])
      )
        return fail("Invalid mod storage key");
      const key = `mod.${entry.manifest.id}:${input["key"]}`;
      scoped = { ...candidate, input: { ...input, key } };
    }
    return handleInvoke(options.handlers, scoped, true);
  }

  function invoke(modId: unknown, request: unknown): Promise<InvokeResult> {
    const pending = invokeRequest(modId, request);
    if (typeof modId !== "string") return pending;
    const calls = active.get(modId) ?? new Set<Promise<InvokeResult>>();
    active.set(modId, calls);
    calls.add(pending);
    return pending.finally(() => {
      calls.delete(pending);
      if (!calls.size) active.delete(modId);
    });
  }

  return {
    list,
    invoke,
    save,
    delete: deleteMod,
    configure,
    terminal,
    releaseTerminalFrame: (frame: unknown) => options.terminals.closeOwner(z.uuid().parse(frame)),
    closeTerminals: () => options.terminals.retainMods(new Set()),
  };
}

export type ModRegistry = ReturnType<typeof createModRegistry>;
