import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { GENERAL_PROJECT_ID, uuidv7, type Project } from "#schema";

import { Composer } from "./Composer";
import type { BoardState } from "./use-board";

const project: Project = {
  id: uuidv7(),
  name: "Bottleneck",
  defaultBranch: "main",
  createdAt: 1000,
  updatedAt: 1000,
  deletedAt: null,
  deviceId: uuidv7(),
};
const board = {
  tasks: [],
  epics: [],
  defaults: { provider: "codex", model: null, effortLevel: null },
  visibility: { disabledProviders: [], disabledModels: {} },
  lastModes: null,
  busy: false,
} as unknown as BoardState;

test("shows the compact agent picker with its fields in a dropdown", () => {
  const html = renderToStaticMarkup(
    createElement(Composer, {
      projects: [project],
      projectId: project.id,
      board,
      onClose: vi.fn(),
    }),
  );
  const menuId =
    /<button[^>]*popoverTarget="([^"]+)"[^>]*aria-label="Agent for this task: Codex/i.exec(
      html,
    )?.[1];
  expect(menuId).toBeDefined();
  const [before, menu] = html.split(`id="${menuId}"`);
  expect(before).not.toContain('name="provider"');
  expect(menu).toMatch(/aria-label="Refresh models".*name="provider".*name="model".*<footer/);
  expect(html.match(/aria-label="Refresh models"/g)).toHaveLength(1);
});

test("adds tags from an icon beside the close button instead of the options row", () => {
  const html = renderToStaticMarkup(
    createElement(Composer, {
      projects: [project],
      projectId: project.id,
      board,
      onClose: vi.fn(),
    }),
  );
  expect(html).toMatch(/aria-label="Add a tag".*aria-label="Close dialog".*<form/);
  expect(html).not.toContain("+ Tags");
});

test("offers epics for projects but not for General", () => {
  const render = (id: string) =>
    renderToStaticMarkup(
      createElement(Composer, {
        projects: [{ ...project, id }],
        projectId: id,
        board,
        onClose: vi.fn(),
      }),
    );
  expect(render(project.id)).toContain('aria-label="Epic: none"');
  expect(render(GENERAL_PROJECT_ID)).not.toContain('aria-label="Epic: none"');
});

test("previews the configured mode before the last-used mode", () => {
  const html = renderToStaticMarkup(
    createElement(Composer, {
      projects: [project],
      projectId: project.id,
      board: {
        ...board,
        visibility: { ...board.visibility, defaultModes: { codex: "fullAccess" } },
        lastModes: { codex: "plan" },
      },
      onClose: vi.fn(),
    }),
  );
  expect(html).toContain('aria-label="Permission mode: Full Access"');
});
