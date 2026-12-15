import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ResizableH } from "./resizable";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
let heights: number[];
let removed: number;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  heights = [];
  removed = 0;
  root = createRoot(host);
  act(() =>
    root.render(
      <ResizableH
        initialHeight={200}
        minHeight={100}
        onResize={(height) => heights.push(height)}
        onRemove={() => {
          removed += 1;
        }}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function fire(type: string, clientY: number, pointerId = 1): void {
  const handle = host.querySelector<HTMLElement>('[data-testid="resize-handle"]');
  if (handle === null) throw new Error("No resize handle");
  handle.setPointerCapture = () => undefined;
  act(() => {
    handle.dispatchEvent(new PointerEvent(type, { bubbles: true, clientY, pointerId }));
  });
}

test("dragging the handle resizes the plot, no shorter than it may be", () => {
  fire("pointerdown", 200);
  fire("pointermove", 250);
  fire("pointermove", 20);
  expect(heights).toEqual([250, 100]);
});

test("a plot dragged shut is removed when the pointer lifts", () => {
  fire("pointerdown", 200);
  fire("pointermove", 50);
  expect(removed).toBe(0);
  fire("pointerup", 50);
  expect(removed).toBe(1);
});

test("a drag the browser called off removes nothing, and the next one starts afresh", () => {
  fire("pointerdown", 200);
  fire("pointermove", 50);
  fire("pointercancel", 50);
  fire("pointerdown", 100, 2);
  fire("pointermove", 110, 2);
  fire("pointerup", 110, 2);
  expect(removed).toBe(0);
  expect(heights).toEqual([100, 110]);
});

test("a second pointer on the handle changes nothing", () => {
  fire("pointerdown", 200, 1);
  fire("pointerdown", 20, 2);
  fire("pointermove", 21, 2);
  fire("pointerup", 21, 2);
  fire("pointermove", 210, 1);
  expect(heights).toEqual([210]);
});
