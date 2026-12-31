import type * as ReactModule from "react";
import { afterEach, expect, test, vi } from "vitest";

import { BrowserPane } from "./BrowserPane";

const mocks = vi.hoisted(() => ({ useState: vi.fn() }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useState: mocks.useState,
  useEffect: () => {},
  useLayoutEffect: () => {},
  useContext: () => null,
  useRef: (current: unknown) => ({ current: current ?? { getBoundingClientRect: () => rect } }),
}));

const rect = { left: 0, top: 0, right: 100, bottom: 100 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function findPage(node: ReactModule.ReactNode): ReactModule.ReactElement<{ onFocus: () => void }> {
  const stack = [node];
  while (stack.length) {
    const next = stack.pop();
    if (Array.isArray(next)) stack.push(...(next as ReactModule.ReactNode[]));
    if (!next || typeof next !== "object" || !("props" in next)) continue;
    const props = next.props as { onFocus?: () => void; tabIndex?: number; children?: never };
    if (props.tabIndex === -1) return next as ReactModule.ReactElement<{ onFocus: () => void }>;
    stack.push(props.children);
  }
  throw new Error("The pane has no page area.");
}

test.each([
  { toast: true, requests: 0 },
  { toast: false, requests: 1 },
])("hands the page the keyboard only when uncovered (toast: $toast)", ({ toast, requests }) => {
  const browser = vi.fn(() => Promise.resolve(null));
  vi.stubGlobal("window", { bottleneck: { browser }, crypto: { randomUUID: () => "pane" } });
  vi.stubGlobal("document", {
    querySelector: () => null,
    querySelectorAll: () => (toast ? [{ getBoundingClientRect: () => rect }] : []),
  });
  // The pane's id, first address, and loaded page; the rest start at their initial values.
  for (const value of ["pane", null, { url: "https://example.test/", error: null }])
    mocks.useState.mockReturnValueOnce([value, vi.fn()]);
  mocks.useState.mockImplementation((initial: unknown) => [initial, vi.fn()]);

  const element = BrowserPane({
    url: undefined,
    active: true,
    covered: false,
    onNavigate: vi.fn(),
    onFocus: vi.fn(),
  });
  findPage(element).props.onFocus();

  expect(browser).toHaveBeenCalledTimes(requests);
});
