import { expect, test } from "vitest";

import { isBackgroundLaunch } from "./background-launch.js";

test.each([
  [{}, false, false],
  [{ BOTTLENECK_HOOKS: "off" }, false, true],
  [{ CLAUDECODE: "1" }, false, true],
  [{ BOTTLENECK_HOOKS: "on", CLAUDECODE: "" }, false, false],
  [{ BOTTLENECK_HOOKS: "off", CLAUDECODE: "1" }, true, false],
])("with %j and packaged %s, a background launch is %s", (env, packaged, expected) => {
  expect(isBackgroundLaunch(env, packaged)).toBe(expected);
});
