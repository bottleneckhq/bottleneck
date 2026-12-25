import { existsSync } from "node:fs";
import { mkdir, realpath, rename } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import { GENERAL_PROJECT_ID } from "#schema";

import { transaction, type Database } from "./db/connection.js";
import {
  boardGuide,
  journalGuide,
  modsGuide,
  writeInstructions,
  writeManagedFile,
  type InstructionPaths,
} from "./instructions.js";
import { createProjectsRepository } from "./repositories/projects.js";
import modAuthoringGuide from "../../../docs/app-v1/mod-authoring.md?raw";

/**
 * Moves General's files from `~/.bottleneck`, where earlier builds kept them. A CLAUDE.md left
 * there would also load for agents in `~/.bottleneck/worktrees`. Never replaces existing files.
 */
export async function moveGeneralFolder(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const name of ["AGENTS.md", "CLAUDE.md", "mods"]) {
    const source = join(from, name);
    const target = join(to, name);
    if (existsSync(source) && !existsSync(target)) await rename(source, target);
  }
}

/**
 * Creates the built-in General project if this device lacks it, restores it if
 * tombstoned, and points its local paths at its folder.
 */
export async function ensureGeneralProject(
  db: Database,
  deviceId: string,
  folders: { root: string; mods: string },
  now = Date.now,
): Promise<void> {
  await mkdir(folders.root, { recursive: true });
  await mkdir(folders.mods, { recursive: true });
  const root = await realpath(folders.root);
  const mods = await realpath(folders.mods);
  const inside = relative(root, mods);
  const extraDirectoryPaths = inside.startsWith("..") || isAbsolute(inside) ? [mods] : [];
  const projects = createProjectsRepository(db);
  transaction(db, () => {
    const timestamp = now();
    const local = {
      projectId: GENERAL_PROJECT_ID,
      deviceId,
      repoPath: root,
      extraDirectoryPaths,
      updatedAt: timestamp,
    };
    const existing = projects.get(GENERAL_PROJECT_ID);
    if (!existing) {
      projects.insert(
        {
          id: GENERAL_PROJECT_ID,
          name: "General",
          defaultBranch: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          deletedAt: null,
          deviceId,
        },
        local,
      );
      return;
    }
    if (existing.deletedAt !== null)
      projects.update({
        ...existing,
        deletedAt: null,
        updatedAt: Math.max(timestamp, existing.updatedAt + 1),
      });
    const saved = projects.getLocal(GENERAL_PROJECT_ID, deviceId);
    if (
      saved?.repoPath !== root ||
      JSON.stringify(saved.extraDirectoryPaths) !== JSON.stringify(extraDirectoryPaths)
    )
      projects.saveLocal(local);
  });
}

/** Keeps General's instructions, and the mod authoring guide they point to, current. */
export async function writeGeneralInstructions(
  root: string,
  paths: InstructionPaths,
): Promise<void> {
  await writeManagedFile(paths.modGuide, [modAuthoringGuide.trim()]);
  await writeInstructions(root, [
    "This folder is Bottleneck's built-in General project, for tasks outside a repository.",
    boardGuide,
    journalGuide(paths.journal),
    modsGuide(paths),
  ]);
}
