import { DEFAULT_WORKFLOW_ID, uuidv7, type Project } from "#schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

import { presetLayout, standardLayout } from "../../../shared/board-layout";
import { BoardSettings } from "./BoardSettings";

const project = (name: string): Project => ({
  id: uuidv7(),
  name,
  defaultBranch: null,
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  deviceId: uuidv7(),
});
const [api, site, blog] = [project("API"), project("Site"), project("Blog")];
const work = {
  id: uuidv7(),
  name: "Work",
  layout: presetLayout("agentReview", uuidv7),
  previous: null,
  problem: null,
};
const group = { id: uuidv7(), name: "Job", projectIds: [api.id, site.id] };

function render(workflows = [work]) {
  const html = renderToStaticMarkup(
    createElement(BoardSettings, {
      board: {
        layout: standardLayout,
        workflows,
        assignments: {
          groups: { [group.id]: work.id },
          projects: { [site.id]: DEFAULT_WORKFLOW_ID },
        },
        projects: [api, blog, site],
        projectGroups: [group],
        busy: false,
        assignWorkflow: vi.fn(),
      },
      onEdit: vi.fn(),
    }),
  );
  const choice = (name: string) => {
    const select = new RegExp(`<select[^>]*aria-label="Workflow for ${name}".*?</select>`).exec(
      html,
    )![0];
    return /selected="">([^<]*)</.exec(select)![1];
  };
  return { html, choice };
}

test("a project can differ from its group", () => {
  const { choice } = render();
  expect(choice("Job")).toBe("Work");
  expect(choice("API")).toBe("Same as group (Work)");
  expect(choice("Site")).toBe("Default");
  expect(choice("Blog")).toBe("Default");
});

test("asks for no choices until there is another workflow", () => {
  const { html } = render([]);
  expect(html).toContain("New workflow");
  expect(html).not.toContain("Workflow for");
});
