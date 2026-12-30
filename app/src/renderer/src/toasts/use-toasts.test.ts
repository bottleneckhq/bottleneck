import type * as ReactModule from "react";
import { expect, it, vi } from "vitest";

import { useToasts } from "./use-toasts";

const setState = vi.hoisted(() => vi.fn());
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: (initial: unknown) => [initial, setState],
  useCallback: (callback: unknown) => callback,
}));

it("drops the kinds of toast the user turned off", () => {
  const { publish } = useToasts((kind) => kind !== "moved");
  expect(publish({ kind: "moved", message: "Moved to QA" }, "merge")).toBe("merge");
  expect(setState).not.toHaveBeenCalled();
  publish({ kind: "done", message: "Moved to Done" });
  publish({ message: "2 tasks queued" });
  expect(setState).toHaveBeenCalledTimes(2);
});
