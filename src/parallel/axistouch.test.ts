import { describe, expect, test } from "bun:test";
import type { AxesDirection } from "./axesdirection";
import { listenAxisTouches } from "./axistouch";

interface At {
  id?: number;
  x: number;
  y: number;
}

/** A brush band in the page that writes down what its touches did. */
function listened(direction: AxesDirection = "horizontal") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const band = document.createElementNS("http://www.w3.org/2000/svg", "g");
  svg.append(band);
  document.body.append(svg);
  const heard: string[] = [];
  listenAxisTouches(band, {
    direction: () => direction,
    position: ({ clientX, clientY }) => (direction === "horizontal" ? clientX : clientY),
    start: (y) => heard.push(`start ${y}`),
    move: (y) => heard.push(`move ${y}`),
    end: () => heard.push("end"),
    cancel: () => heard.push("cancel"),
    tap: (y) => heard.push(`tap ${y}`),
  });
  /** Sends `type` for the first of `touches`, all of them down but for an end. */
  const send = (type: string, touches: At[], { on = band as Element, cancelable = true } = {}) => {
    const points = touches.map(({ id = 1, x, y }) => ({ identifier: id, clientX: x, clientY: y }));
    const event = new Event(type, { bubbles: true, cancelable });
    Object.assign(event, {
      touches: type === "touchend" ? points.slice(1) : points,
      changedTouches: points.slice(0, 1),
    });
    on.dispatchEvent(event);
    return event;
  };
  return { band, heard, send, remove: () => svg.remove() };
}

describe("touches on an axis", () => {
  test("a drag along the axis brushes and keeps the page still", () => {
    const { heard, send, remove } = listened();
    send("touchstart", [{ x: 50, y: 50 }]);
    expect(send("touchmove", [{ x: 53, y: 50 }]).defaultPrevented).toBe(false);
    expect(send("touchmove", [{ x: 80, y: 60 }]).defaultPrevented).toBe(true);
    expect(send("touchend", [{ x: 80, y: 60 }]).defaultPrevented).toBe(true);
    expect(heard).toEqual(["start 50", "move 80", "end"]);
    remove();
  });

  test("a swipe across the axis is left to the browser, whatever it does next", () => {
    const { heard, send, remove } = listened("vertical");
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchmove", [{ x: 80, y: 55 }]);
    expect(send("touchmove", [{ x: 80, y: 200 }]).defaultPrevented).toBe(false);
    send("touchend", [{ x: 80, y: 200 }]);
    expect(heard).toEqual([]);
    remove();
  });

  test("a touch the browser already scrolls with never brushes", () => {
    const { heard, send, remove } = listened();
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchmove", [{ x: 80, y: 50 }], { cancelable: false });
    send("touchmove", [{ x: 90, y: 50 }]);
    expect(heard).toEqual([]);
    remove();
  });

  test("a move told only by where the touch ends still brushes, and a still one taps", () => {
    const { heard, send, remove } = listened();
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchend", [{ x: 60, y: 51 }]);
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchend", [{ x: 51, y: 60 }]);
    expect(heard).toEqual(["start 50", "move 60", "end"]);
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchend", [{ x: 52, y: 51 }]);
    expect(heard.slice(3)).toEqual(["tap 50"]);
    remove();
  });

  test("a second finger anywhere, or the browser, calls the brush off", () => {
    const { heard, send, remove } = listened();
    const second = { id: 2, x: 10, y: 10 };
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchmove", [{ x: 80, y: 50 }]);
    send("touchstart", [second, { x: 80, y: 50 }], { on: document.body });
    send("touchend", [{ x: 80, y: 50 }]);
    expect(heard).toEqual(["start 50", "move 80", "cancel"]);
    send("touchstart", [{ x: 50, y: 50 }]);
    send("touchmove", [{ x: 80, y: 50 }]);
    send("touchcancel", [{ x: 80, y: 50 }]);
    expect(heard.slice(3)).toEqual(["start 50", "move 80", "cancel"]);
    send("touchstart", [second, { x: 80, y: 50 }]);
    send("touchmove", [second, { x: 80, y: 50 }]);
    expect(heard).toHaveLength(6);
    remove();
  });

  test("nothing is heard of a touch whose band went away", () => {
    const { band, heard, send, remove } = listened();
    const begin = (): void => {
      send("touchstart", [{ x: 50, y: 50 }]);
      send("touchmove", [{ x: 80, y: 50 }]);
    };
    begin();
    const parent = band.parentNode;
    band.remove();
    // Browsers keep sending a touch to the element it started on.
    send("touchmove", [{ x: 90, y: 50 }]);
    send("touchend", [{ x: 90, y: 50 }]);
    expect(heard).toEqual(["start 50", "move 80"]);
    parent?.append(band);
    begin();
    band.remove();
    send(
      "touchstart",
      [
        { id: 2, x: 10, y: 10 },
        { x: 80, y: 50 },
      ],
      { on: document.body },
    );
    expect(heard).toHaveLength(4);
    remove();
  });
});
