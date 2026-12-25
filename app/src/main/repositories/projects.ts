import {
  GENERAL_PROJECT_ID,
  projectSchema,
  projectDeviceLocalSchema,
  type Project,
  type ProjectDeviceLocal,
} from "#schema";

import { transaction, type Database } from "../db/connection.js";

const KNOWN = new Set([
  "id",
  "name",
  "defaultBranch",
  "createdAt",
  "updatedAt",
  "deletedAt",
  "deviceId",
]);

type Row = Record<string, unknown>;

function fromRow(row: Row): Project {
  return projectSchema.parse({
    ...(JSON.parse(String(row["extra"])) as object),
    id: row["id"],
    name: row["name"],
    defaultBranch: row["default_branch"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    deletedAt: row["deleted_at"],
    deviceId: row["device_id"],
  });
}

export function createProjectsRepository(db: Database) {
  return {
    /** General first, then by name. */
    list(): Project[] {
      return db
        .prepare(
          "SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY id = ? DESC, name COLLATE NOCASE",
        )
        .all(GENERAL_PROJECT_ID)
        .map(fromRow);
    },

    get(id: string): Project | null {
      const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id);
      return row ? fromRow(row) : null;
    },

    getLocal(projectId: string, deviceId: string): ProjectDeviceLocal | null {
      const row = db
        .prepare("SELECT * FROM project_device_local WHERE project_id = ? AND device_id = ?")
        .get(projectId, deviceId);
      return row
        ? projectDeviceLocalSchema.parse({
            projectId: row["project_id"],
            deviceId: row["device_id"],
            repoPath: row["repo_path"],
            extraDirectoryPaths: JSON.parse(String(row["extra_directory_paths"])) as unknown,
            updatedAt: row["updated_at"],
          })
        : null;
    },

    /** This device's most recently saved project folder, excluding General. */
    lastLocalRepoPath(deviceId: string): string | null {
      const row = db
        .prepare(
          `SELECT l.repo_path FROM project_device_local l JOIN projects p ON p.id = l.project_id
           WHERE l.device_id = ? AND p.id != ? AND p.deleted_at IS NULL
           ORDER BY l.updated_at DESC LIMIT 1`,
        )
        .get(deviceId, GENERAL_PROJECT_ID);
      return row ? String(row["repo_path"]) : null;
    },

    /** Device-local paths never enter the change log. */
    saveLocal(input: ProjectDeviceLocal): void {
      const paths = projectDeviceLocalSchema.parse(input);
      db.prepare(
        `INSERT INTO project_device_local
        (project_id, device_id, repo_path, extra_directory_paths, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id, device_id) DO UPDATE SET repo_path = excluded.repo_path,
          extra_directory_paths = excluded.extra_directory_paths, updated_at = excluded.updated_at`,
      ).run(
        paths.projectId,
        paths.deviceId,
        paths.repoPath,
        JSON.stringify(paths.extraDirectoryPaths),
        paths.updatedAt,
      );
    },

    /** Saves an existing project's fields, preserving its ID and origin device. */
    update(input: Project): Project {
      const project = projectSchema.parse(input);
      const extra = Object.fromEntries(Object.entries(project).filter(([key]) => !KNOWN.has(key)));
      transaction(db, () => {
        db.prepare(
          `UPDATE projects SET name = ?, default_branch = ?, updated_at = ?, deleted_at = ?, extra = ?
           WHERE id = ?`,
        ).run(
          project.name,
          project.defaultBranch,
          project.updatedAt,
          project.deletedAt,
          JSON.stringify(extra),
          project.id,
        );
        db.prepare(
          "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('project', ?, ?)",
        ).run(project.id, project.updatedAt);
      });
      return project;
    },

    insert(input: Project, local?: ProjectDeviceLocal): Project {
      const project = projectSchema.parse(input);
      const paths = local === undefined ? undefined : projectDeviceLocalSchema.parse(local);
      if (paths && paths.projectId !== project.id)
        throw new Error("Local paths belong to a different project");
      const extra = Object.fromEntries(Object.entries(project).filter(([key]) => !KNOWN.has(key)));
      transaction(db, () => {
        db.prepare(
          `INSERT INTO projects (id, name, default_branch, created_at, updated_at, deleted_at, device_id, extra)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          project.id,
          project.name,
          project.defaultBranch,
          project.createdAt,
          project.updatedAt,
          project.deletedAt,
          project.deviceId,
          JSON.stringify(extra),
        );
        if (paths) {
          db.prepare(
            `INSERT INTO project_device_local
            (project_id, device_id, repo_path, extra_directory_paths, updated_at)
            VALUES (?, ?, ?, ?, ?)`,
          ).run(
            paths.projectId,
            paths.deviceId,
            paths.repoPath,
            JSON.stringify(paths.extraDirectoryPaths),
            paths.updatedAt,
          );
        }
        db.prepare(
          "INSERT INTO change_log (entity, entity_id, changed_at) VALUES ('project', ?, ?)",
        ).run(project.id, project.updatedAt);
      });
      return project;
    },
  };
}

export type ProjectsRepository = ReturnType<typeof createProjectsRepository>;
