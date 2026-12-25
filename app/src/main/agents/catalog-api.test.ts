import { API_VERSION_HEADER, CLIENT_VERSION_HEADER } from "#api";
import { expect, test, vi } from "vitest";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { getOrCreateDeviceId } from "../repositories/meta.js";
import { createEventsRepository } from "../repositories/events.js";
import { createProjectsService } from "../services/projects.js";
import { createTasksService } from "../services/tasks.js";
import { createSettingsService } from "../services/settings.js";

test("catalog uses the validated public API and rejects unsupported providers", async () => {
  const db = openDatabase(":memory:");
  try {
    migrate(db, migrations);
    const deviceId = getOrCreateDeviceId(db);
    const catalog = {
      provider: "codex" as const,
      models: [
        {
          id: "future",
          label: "Future",
          isDefault: true,
          supportedEfforts: ["low", "max"],
          defaultEffort: "low",
        },
      ],
    };
    const claude = {
      provider: "claude",
      models: [{ ...catalog.models[0], id: "opus", label: "Opus 5.5" }],
    };
    const discoverModels = vi.fn().mockResolvedValueOnce(catalog).mockResolvedValueOnce(claude);
    const handlers = createHandlers({
      appVersion: "0.0.0",
      projects: createProjectsService(db, deviceId),
      tasks: createTasksService(db, deviceId),
      settings: createSettingsService(db, deviceId),
      events: createEventsRepository(db),
      discoverModels,
    });
    const request = (provider: string) => ({
      operation: "agents.catalog",
      input: { provider },
      headers: { [API_VERSION_HEADER]: "1", [CLIENT_VERSION_HEADER]: "0.0.0" },
    });
    expect(await handleInvoke(handlers, request("codex"), false)).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(discoverModels).not.toHaveBeenCalled();
    expect(await handleInvoke(handlers, request("codex"), true)).toEqual({
      ok: true,
      data: catalog,
    });
    expect(await handleInvoke(handlers, request("claude"), true)).toEqual({
      ok: true,
      data: claude,
    });
    expect(await handleInvoke(handlers, request("custom"), true)).toMatchObject({
      ok: false,
      error: { code: "not_implemented" },
    });
    expect(discoverModels.mock.calls).toEqual([["codex"], ["claude"]]);
    discoverModels.mockRejectedValueOnce(new Error("CLI unavailable"));
    expect(await handleInvoke(handlers, request("codex"), true)).toMatchObject({
      ok: false,
      error: { message: "CLI unavailable" },
    });
  } finally {
    db.close();
  }
});
