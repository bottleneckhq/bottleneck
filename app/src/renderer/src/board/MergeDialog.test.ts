import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";

import type { LocalEdits, MergeRequest } from "../../../shared/ipc";
import { MergeDialog } from "./MergeDialog";

const request: MergeRequest = {
  id: 1,
  title: "Fix login",
  target: "main",
  projectPath: "/repo",
  checkCommand: "",
  message: "Fix the login",
  conflicts: [],
  directories: [],
};
const render = (conflicts: string[] | null, localEdits: LocalEdits | null = null) =>
  renderToStaticMarkup(
    createElement(MergeDialog, {
      request: {
        ...request,
        conflicts,
        directories: [
          {
            directory: null,
            target: "main",
            projectPath: "/repo",
            checkCommand: "",
            conflicts,
            localEdits,
          },
        ],
      },
      onAnswer: () => {},
    }),
  );

test("a clean merge is approved with Merge", () => {
  const html = render([]);
  expect(html).toContain("Merge into main?");
  expect(html).toMatch(/>Merge<\/button>/);
  expect(html).not.toContain("tokens");
});

test("expected conflicts are listed, and approving spends an agent turn on them", () => {
  const files = Array.from({ length: 10 }, (_, index) => `src/${index}.ts`);
  const html = render(files);
  expect(html).toContain("Resolve conflicts with main?");
  expect(html).toContain("these 10 files");
  expect(html).toContain("<li>src/7.ts</li>");
  expect(html).not.toContain("src/8.ts");
  expect(html).toContain("<li>and 2 more</li>");
  expect(html).toContain("uses tokens");
  expect(html).toMatch(/>Resolve with agent<\/button>/);
});

test("uncommitted edits in the way can be combined or given to the agent", () => {
  const html = render([], { files: ["README.md"], conflict: false });
  expect(html).toContain("This file has uncommitted edits");
  expect(html).toContain("<li>README.md</li>");
  expect(html).toContain("nothing checks that they work together");
  expect(html).toMatch(/>Combine and merge<\/button>/);
  expect(html).toMatch(/>Resolve with agent<\/button>/);
  expect(html).not.toMatch(/>Merge<\/button>/);
});

test("uncommitted edits to the same lines can only go to the agent", () => {
  const html = render([], { files: ["README.md", "a.ts"], conflict: true });
  expect(html).toContain("These 2 files have uncommitted edits");
  expect(html).toContain("change the same lines");
  expect(html).not.toContain("Combine and merge");
  expect(html).toMatch(/>Resolve with agent<\/button>/);
});

test("conflicts with the target are resolved before uncommitted edits", () => {
  const html = render(["a.ts"], { files: ["README.md"], conflict: false });
  expect(html).toContain("Resolve conflicts with main?");
  expect(html).not.toContain("README.md");
});

test("an untested merge says the agent may resolve conflicts", () => {
  const html = render(null);
  expect(html).toContain("can&#x27;t test for conflicts");
  expect(html).toMatch(/>Merge<\/button>/);
});

test("names the project folder by its folder, like the other directories", () => {
  const entry = { target: "main", checkCommand: "", conflicts: [], localEdits: null };
  const html = renderToStaticMarkup(
    createElement(MergeDialog, {
      request: {
        ...request,
        directories: [
          { ...entry, directory: null, projectPath: "/code/web" },
          { ...entry, directory: "api", projectPath: "/code/api" },
        ],
      },
      onAnswer: () => {},
    }),
  );
  expect(html).toContain("web: /code/web");
  expect(html).not.toContain("Project folder");
});

test("resolving says which session and model the turn will use", () => {
  const html = renderToStaticMarkup(
    createElement(MergeDialog, {
      request: {
        ...request,
        directories: [
          {
            directory: null,
            target: "main",
            projectPath: "/repo",
            checkCommand: "",
            conflicts: ["a.ts"],
            localEdits: null,
          },
        ],
        agent: {
          provider: "claude",
          model: "claude-opus-5-6",
          effort: "high",
          canResume: true,
          suggestNewSession: true,
          contextTokens: 180_000,
        },
      },
      onAnswer: () => {},
    }),
  );
  expect(html).toContain("New session · ");
  expect(html).toContain("high");
  expect(html).toContain('aria-label="Resolve options"');
});
