import { describe, expect, test } from "bun:test";
import { ScrollGate, touchIntent } from "./touch";

test("a touch is undecided within the slop, then goes the way it set out", () => {
  expect(touchIntent(3, 4)).toBeNull();
  expect(touchIntent(2, 9)).toBe("along");
  expect(touchIntent(9, -2)).toBe("across");
  expect(touchIntent(7, 7)).toBe("across");
});

describe("scroll gate", () => {
  function gated() {
    const plot = document.createElement("div");
    const inner = document.createElement("div");
    plot.append(inner);
    const gate = new ScrollGate(plot);
    let heard = 0;
    inner.addEventListener("touchmove", () => {
      heard += 1;
    });
    const send = (type: string, clientX: number, clientY: number): void => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { touches: [{ clientX, clientY }] });
      inner.dispatchEvent(event);
    };
    return { gate, send, heard: () => heard };
  }

  test("a touch that sets out sideways reaches the plot, up and down included", () => {
    const { gate, send, heard } = gated();
    send("touchstart", 100, 100);
    send("touchmove", 102, 101);
    expect(heard()).toBe(0);
    send("touchmove", 115, 103);
    send("touchmove", 115, 180);
    expect(heard()).toBe(2);
    expect(gate.scrolled).toBe(false);
  });

  test("a touch that sets out up or down never does, until the next touch", () => {
    const { gate, send, heard } = gated();
    send("touchstart", 100, 100);
    send("touchmove", 102, 120);
    send("touchmove", 190, 120);
    expect(heard()).toBe(0);
    expect(gate.scrolled).toBe(true);
    send("touchstart", 100, 100);
    expect(gate.scrolled).toBe(false);
  });
});
