import { spawnSync } from "node:child_process";

import { expect, test } from "vitest";

import { guardFastForward } from "./git.js";

const [zero, parent, commit, other] = ["0", "1", "2", "3"].map((digit) => digit.repeat(40));
const branch = `${parent} ${commit} refs/heads/main`;

// Git versions differ in how they report HEAD, and tests only run one of them.
test.skipIf(process.platform === "win32").each([
  ["HEAD with its old value", [`${parent} ${commit} HEAD`, branch], 0],
  ["HEAD without an old value", [`${zero} ${commit} HEAD`, branch], 0],
  ["no HEAD", [branch], 0],
  ["a detached HEAD", [`${zero} ${commit} HEAD`], 1],
  ["another branch", [`${zero} ${commit} HEAD`, `${parent} ${commit} refs/heads/other`], 1],
  ["a moved branch", [`${zero} ${commit} HEAD`, `${other} ${commit} refs/heads/main`], 1],
  ["a branch without an old value", [`${zero} ${commit} refs/heads/main`], 1],
  ["another old value for HEAD", [`${other} ${commit} HEAD`, branch], 1],
  ["another new value for HEAD", [`${zero} ${other} HEAD`, branch], 1],
])("the merge guard checks %s", (_, lines, code) => {
  const result = spawnSync("sh", ["-c", guardFastForward, "guard", "prepared"], {
    input: lines.join("\n") + "\n",
    env: {
      ...process.env,
      BOTTLENECK_LAND_REF: "refs/heads/main",
      BOTTLENECK_LAND_PARENT: parent,
      BOTTLENECK_LAND_COMMIT: commit,
    },
  });
  expect(result.status).toBe(code);
});
