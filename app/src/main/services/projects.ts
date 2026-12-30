import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import type { Operations } from "#api";
import { GENERAL_PROJECT_ID, projectSchema, uuidv7 } from "#schema";
import type { z } from "zod";

import { transaction, type Database } from "../db/connection.js";
import {
  projectDefaultsKey,
  readWorktreeConfig,
  worktreeConfigKey,
} from "../../shared/worktrees.js";
import { isRepository } from "../execution/git.js";
import { ApiError } from "../ipc/router.js";
import { createProjectsRepository } from "../repositories/projects.js";
import { createSettingsService } from "./settings.js";

/** A path in `saved` was valid when it was added, so it is kept even if its folder is gone now. */
async function directory(
  path: string,
  label: string,
  saved: readonly string[] = [],
): Promise<string> {
  if (!isAbsolute(path)) throw new ApiError("invalid_input", `${label} must be an absolute path`);
  try {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory()) throw new Error("Not a directory");
    return canonical;
  } catch {
    if (saved.includes(path)) return path;
    throw new ApiError("invalid_input", `${label} must be an existing directory`);
  }
}

export function createProjectsService(db: Database, deviceId: string, now = Date.now) {
  const projects = createProjectsRepository(db);
  const settings = createSettingsService(db, deviceId, now);
  const extraDirectories = (paths: string[], saved?: readonly string[]) =>
    Promise.all(paths.map((path, index) => directory(path, `Extra directory ${index + 1}`, saved)));
  return {
    list: projects.list,
    get: projects.get,
    /** This device's folder and extra directories, for the trusted desktop window only. */
    localPaths(projectId: string) {
      const local = projects.getLocal(projectId, deviceId);
      return local && { repoPath: local.repoPath, extraDirectoryPaths: local.extraDirectoryPaths };
    },
    lastRepoPath: () => projects.lastLocalRepoPath(deviceId),
    async create(input: z.output<Operations["projects.create"]["input"]>) {
      const name = input.name.trim();
      if (!name) throw new ApiError("invalid_input", "Project name is required");
      const repoPath = await directory(input.repoPath, "Project folder");
      const extraDirectoryPaths = await extraDirectories(input.extraDirectoryPaths ?? []);
      const git = await isRepository(repoPath);
      const timestamp = now();
      const parsed = projectSchema.safeParse({
        id: uuidv7(),
        name,
        defaultBranch: input.defaultBranch?.trim() || null,
        createdAt: timestamp,
        updatedAt: timestamp,
        deletedAt: null,
        deviceId,
      });
      if (!parsed.success) throw new ApiError("invalid_input", parsed.error.message);
      return transaction(db, () => {
        const project = projects.insert(parsed.data, {
          projectId: parsed.data.id,
          deviceId,
          repoPath,
          extraDirectoryPaths,
          updatedAt: timestamp,
        });
        const defaults = settings.get({ scope: "app", projectId: null, key: projectDefaultsKey });
        if (defaults) {
          const config = readWorktreeConfig(defaults.value);
          settings.update({
            scope: "project",
            projectId: project.id,
            key: worktreeConfigKey,
            // Tasks can't start in a worktree outside Git.
            value: { ...config, enabled: config.enabled && git },
          });
        }
        return project;
      });
    },
    /**
     * Edits a project and this device's paths. Paths apply from the next run. Only new paths must
     * exist, so a folder that was moved or deleted doesn't block other edits.
     */
    async update(input: z.output<Operations["projects.update"]["input"]>) {
      const existing = projects.get(input.id);
      if (!existing || existing.deletedAt !== null)
        throw new ApiError("not_found", `Project ${input.id} not found`);
      if (existing.id === GENERAL_PROJECT_ID)
        throw new ApiError("invalid_input", "General is managed by Bottleneck and can't be edited");
      const name = input.name === undefined ? existing.name : input.name.trim();
      if (!name) throw new ApiError("invalid_input", "Project name is required");
      const saved = projects.getLocal(existing.id, deviceId);
      const repoPath =
        input.repoPath === undefined
          ? undefined
          : await directory(input.repoPath, "Project folder", saved ? [saved.repoPath] : []);
      const extraDirectoryPaths =
        input.extraDirectoryPaths === undefined
          ? undefined
          : await extraDirectories(input.extraDirectoryPaths, saved?.extraDirectoryPaths);
      const timestamp = Math.max(now(), existing.updatedAt + 1);
      const parsed = projectSchema.safeParse({
        ...existing,
        name,
        defaultBranch:
          input.defaultBranch === undefined
            ? existing.defaultBranch
            : input.defaultBranch?.trim() || null,
        updatedAt: timestamp,
      });
      if (!parsed.success) throw new ApiError("invalid_input", parsed.error.message);
      return transaction(db, () => {
        if (repoPath !== undefined || extraDirectoryPaths !== undefined) {
          const local = projects.getLocal(existing.id, deviceId);
          const nextRepoPath = repoPath ?? local?.repoPath;
          if (!nextRepoPath) throw new ApiError("invalid_input", "Project folder is required");
          projects.saveLocal({
            projectId: existing.id,
            deviceId,
            repoPath: nextRepoPath,
            extraDirectoryPaths: extraDirectoryPaths ?? local?.extraDirectoryPaths ?? [],
            updatedAt: timestamp,
          });
        }
        return projects.update(parsed.data);
      });
    },
  };
}

export type ProjectsService = ReturnType<typeof createProjectsService>;
