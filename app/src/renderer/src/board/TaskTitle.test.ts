import type * as ReactModule from "react";
import { expect, it, vi } from "vitest";

import { TaskTitle } from "./TaskTitle";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof ReactModule>()),
  useRef: (current: unknown) => ({ current }),
}));

function rename(key: string, metaKey = false) {
  const onChange = vi.fn();
  const onSave = vi.fn();
  const { props } = TaskTitle({ title: "Old", value: "New", onChange, onSave }) as unknown as {
    props: { onKeyDown: (event: unknown) => void; onBlur: () => void };
  };
  const event = {
    key,
    nativeEvent: { key, metaKey, ctrlKey: false, altKey: false, isComposing: false },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    currentTarget: { blur: props.onBlur },
  };
  props.onKeyDown(event);
  return { onChange, onSave, event };
}

it.each([
  ["Enter", false],
  ["s", true],
] as const)("saves once on %s", (key, metaKey) => {
  const { onChange, onSave } = rename(key, metaKey);
  expect(onSave).toHaveBeenCalledOnce();
  expect(onChange).not.toHaveBeenCalled();
});

it("cancels on Escape without closing the task", () => {
  const { onChange, onSave, event } = rename("Escape");
  expect(onChange).toHaveBeenCalledExactlyOnceWith(null);
  expect(onSave).not.toHaveBeenCalled();
  expect(event.stopPropagation).toHaveBeenCalled();
});

it("keeps editing while typing", () => {
  const { onChange, onSave } = rename("s");
  expect(onSave).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
});
