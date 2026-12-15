import { describe, expect, test } from "bun:test";
import { listenTaps, ScrollGate, touchIntent } from "./touch";

type At = [x: number, y: number];

/** An SVG element with a child, and a way to send it touches as a browser does. */
function touched() {
  const element = document.createElementNS("http://www.w3.org/2000/svg", "g");
  const inner = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  element.append(inner);
  const send = (type: string, touches: At[], changed: At[] = touches): void => {
    const points = (list: At[]) =>
      list.map(([clientX, clientY], identifier) => ({ identifier, clientX, clientY }));
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { touches: points(touches), changedTouches: points(changed) });
    inner.dispatchEvent(event);
  };
  return { element, inner, send };
}

test("a touch is a drag along its target, a scroll across it, and neither before it moves", () => {
  expect(touchIntent(4, 3)).toBeNull();
  expect(touchIntent(-20, 8)).toBe("drag");
  expect(touchIntent(8, -20)).toBe("scroll");
  expect(touchIntent(7, 7)).toBe("scroll");
});

describe("taps", () => {
  function tappable() {
    const { element, send } = touched();
    let taps = 0;
    listenTaps(element, () => {
      taps += 1;
    });
    return { send, taps: () => taps };
  }

  test("a finger that lifts where it came down taps", () => {
    const { send, taps } = tappable();
    send("touchstart", [[50, 50]]);
    send("touchmove", [[52, 51]]);
    send("touchend", [], [[52, 51]]);
    expect(taps()).toBe(1);
  });

  test("one that wandered off does not, even back where it started", () => {
    const { send, taps } = tappable();
    send("touchstart", [[50, 50]]);
    send("touchmove", [[90, 50]]);
    send("touchmove", [[50, 50]]);
    send("touchend", [], [[50, 50]]);
    expect(taps()).toBe(0);
    // Some browsers report a short move only where the touch ends.
    send("touchstart", [[50, 50]]);
    send("touchend", [], [[62, 50]]);
    expect(taps()).toBe(0);
  });

  test("two fingers, or a touch the browser took, do not", () => {
    const { send, taps } = tappable();
    send("touchstart", [[50, 50]]);
    const both: At[] = [
      [50, 50],
      [90, 50],
    ];
    send("touchstart", both, [both[1]]);
    send("touchend", [both[1]], [both[0]]);
    send("touchend", [], [both[1]]);
    send("touchstart", [[50, 50]]);
    send("touchcancel", [], [[50, 50]]);
    send("touchend", [], [[50, 50]]);
    expect(taps()).toBe(0);
  });
});

describe("scroll gate", () => {
  function gated() {
    const { element, inner, send } = touched();
    const gate = new ScrollGate();
    gate.guard(element);
    let heard = 0;
    inner.addEventListener("touchmove", () => {
      heard += 1;
    });
    return { gate, send, heard: () => heard };
  }

  test("a touch that sets out sideways reaches the plot, up and down included", () => {
    const { gate, send, heard } = gated();
    send("touchstart", [[100, 100]]);
    send("touchmove", [[102, 101]]);
    expect(heard()).toBe(0);
    send("touchmove", [[115, 103]]);
    send("touchmove", [[115, 180]]);
    expect(heard()).toBe(2);
    expect(gate.scrolled).toBe(false);
    expect(gate.dragged).toEqual({ from: 100, to: 115 });
  });

  test("a touch that sets out up or down never does, until the next touch", () => {
    const { gate, send, heard } = gated();
    send("touchstart", [[100, 100]]);
    send("touchmove", [[102, 120]]);
    send("touchmove", [[190, 120]]);
    expect(heard()).toBe(0);
    expect(gate.scrolled).toBe(true);
    expect(gate.dragged).toBeNull();
    send("touchstart", [[100, 100]]);
    expect(gate.scrolled).toBe(false);
  });

  test("a second finger does not change what the first one is for", () => {
    const { gate, send, heard } = gated();
    send("touchstart", [[100, 100]]);
    send("touchmove", [[100, 130]]);
    send("touchstart", [
      [100, 130],
      [200, 130],
    ]);
    send("touchmove", [
      [80, 130],
      [220, 130],
    ]);
    expect(heard()).toBe(0);
    expect(gate.scrolled).toBe(true);
  });

  test("a finger down since before the plot was drawn is left alone", () => {
    const { gate, send, heard } = gated();
    send("touchmove", [[100, 130]]);
    expect(heard()).toBe(1);
    expect(gate.scrolled).toBe(false);
  });
});
