import { describe, expect, it, vi } from "vitest";
import { shortcutAnchor, suggestionPlacement } from "./prompt-position";

describe("suggestion placement at the typed shortcut", () => {
  it("opens directly below the text line instead of the textarea's bottom", () => {
    expect(
      suggestionPlacement(
        { left: 130, top: 140, bottom: 160 },
        { width: 1000, height: 800 },
        { width: 360, height: 200 },
      ),
    ).toMatchObject({ left: 130, top: 164, side: "below" });
  });

  it("flips just above the same line when the bottom of the viewport is close", () => {
    expect(
      suggestionPlacement(
        { left: 130, top: 740, bottom: 760 },
        { width: 1000, height: 800 },
        { width: 360, height: 200 },
      ),
    ).toMatchObject({ left: 130, top: 536, side: "above" });
  });

  it("keeps a short menu below the line when it fits", () => {
    expect(
      suggestionPlacement(
        { left: 130, top: 700, bottom: 720 },
        { width: 1000, height: 800 },
        { width: 360, height: 40 },
      ),
    ).toMatchObject({ top: 724, side: "below" });
  });

  it("clamps the menu to the right edge and the width of a narrow frame", () => {
    expect(
      suggestionPlacement(
        { left: 280, top: 60, bottom: 80 },
        { width: 320, height: 500 },
        { width: 360, height: 200 },
      ),
    ).toMatchObject({ left: 8, width: 304, top: 84 });
    expect(
      suggestionPlacement(
        { left: 950, top: 60, bottom: 80 },
        { width: 1000, height: 500 },
        { width: 360, height: 200 },
      ).left,
    ).toBe(632);
  });

  it("limits menu height to the space available beside the line", () => {
    const placed = suggestionPlacement(
      { left: 20, top: 120, bottom: 140 },
      { width: 400, height: 300 },
      { width: 360, height: 900 },
    );
    expect(placed).toMatchObject({ side: "below", top: 144, maxHeight: 148 });
    expect(placed.top + placed.maxHeight).toBe(292);
  });
});

function mirrorFixture(wrapped = false) {
  const mirror = {
    style: { setProperty: vi.fn() },
    setAttribute: vi.fn(),
    append: vi.fn(),
    remove: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  };
  const trigger = { textContent: "", getClientRects: () => [{ left: 50, top: 70 }] };
  const caret = {
    textContent: "",
    getClientRects: () => [{ left: wrapped ? 30 : 100, top: wrapped ? 90 : 70 }],
  };
  const nodes = [mirror, trigger, caret];
  const document = {
    createElement: vi.fn(() => nodes.shift()),
    createTextNode: vi.fn((text) => ({ textContent: text })),
    body: { append: vi.fn() },
    defaultView: {
      getComputedStyle: () => ({
        borderLeftWidth: "1px",
        borderRightWidth: "1px",
        fontSize: "13px",
        lineHeight: "20px",
        getPropertyValue: (name: string) => (name === "font-family" ? "monospace" : ""),
      }),
    },
  };
  const input = {
    ownerDocument: document,
    value: "Previous line\nUse #opus",
    wrap: "soft",
    clientWidth: 300,
    scrollTop: 40,
    scrollLeft: 12,
    getBoundingClientRect: () => ({ left: 80, top: 100, bottom: 700 }),
  } as unknown as HTMLTextAreaElement;
  return { input, mirror, trigger, caret, document };
}

describe("textarea shortcut geometry", () => {
  it("uses the shortcut's line and horizontal position, including textarea scrolling", () => {
    const fixture = mirrorFixture();
    expect(shortcutAnchor(fixture.input, 18, 23)).toEqual({ left: 118, top: 130, bottom: 150 });
    expect(fixture.mirror.style.setProperty).toHaveBeenCalledWith("font-family", "monospace");
    expect(fixture.mirror.style).toMatchObject({ width: "302px", whiteSpace: "pre-wrap" });
    expect(fixture.document.createTextNode).toHaveBeenCalledWith("Previous line\nUse ");
    expect(fixture.trigger.textContent).toBe("#opus");
    expect(fixture.mirror.remove).toHaveBeenCalledOnce();
  });

  it("anchors to the caret's current line when a shortcut wraps", () => {
    const fixture = mirrorFixture(true);
    expect(shortcutAnchor(fixture.input, 18, 23)).toEqual({ left: 98, top: 150, bottom: 170 });
  });
});
