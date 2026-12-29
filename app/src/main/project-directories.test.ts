import { expect, test } from "vitest";

import { projectDirectories, projectDirectoryPath } from "./project-directories.js";

test("names extra directories by folder, adding parents only when names repeat", () => {
  const local = {
    repoPath: "/code/web",
    extraDirectoryPaths: ["/code/docs", "/code/api", "/work/api", "/code/docs"],
  };
  expect(projectDirectories(local)).toEqual([
    { directory: null, name: "web", path: "/code/web" },
    { directory: "docs", name: "docs", path: "/code/docs" },
    { directory: "code/api", name: "code/api", path: "/code/api" },
    { directory: "work/api", name: "work/api", path: "/work/api" },
  ]);
  expect(projectDirectoryPath(local)).toBe("/code/web");
  expect(projectDirectoryPath(local, "work/api")).toBe("/work/api");
  expect(projectDirectoryPath(local, "api")).toBeUndefined();
});
