import { describe, expect, test } from "bun:test";
import {
  axesChoice,
  axesDirection,
  heldScreenHeight,
  isAxesChoice,
  labelStep,
  stackedHeight,
  stackedLayout,
  uprightHeight,
} from "./axesdirection";

describe("axes direction", () => {
  test("narrow plots stack their axes unless told otherwise", () => {
    expect(axesDirection("auto", 390)).toBe("horizontal");
    expect(axesDirection("auto", 844)).toBe("vertical");
    expect(axesDirection("vertical", 390)).toBe("vertical");
    expect(axesDirection("horizontal", 1600)).toBe("horizontal");
  });

  test("picking the direction the width calls for keeps following the width", () => {
    expect(axesChoice("horizontal", 390)).toBe("auto");
    expect(axesChoice("vertical", 390)).toBe("vertical");
    expect(axesChoice("vertical", 1600)).toBe("auto");
  });

  test("a saved direction is validated", () => {
    expect(["auto", "vertical", "horizontal", "sideways", 1].map(isAxesChoice)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });
});

describe("stacked axes", () => {
  test("share the length they have", () => {
    const { first, spacing, contentWidth } = stackedLayout(9, 608);
    expect(contentWidth).toBe(608);
    expect(first + 8 * spacing).toBeLessThan(608 - 8);
    expect(spacing).toBe((608 - 96) / 8);
  });

  test("scroll rather than crowd", () => {
    const { spacing, contentWidth } = stackedLayout(30, 600);
    expect(spacing).toBe(60);
    expect(contentWidth).toBe(96 + 29 * 60);
  });

  test("one axis, or none, needs no spacing", () => {
    expect(stackedLayout(1, 300).spacing).toBe(0);
    expect(stackedLayout(0, 300).contentWidth).toBe(300);
  });

  test("open as tall as they are comfortable, within the screen", () => {
    expect(stackedHeight(5, 844)).toBe(96 + 4 * 72);
    expect(stackedHeight(30, 844)).toBe(608);
    expect(stackedHeight(0, 844)).toBe(260);
  });
});

test("upright axes leave room on a touch screen to scroll the page", () => {
  expect(uprightHeight(1080, false)).toBe(600);
  expect(uprightHeight(390, false)).toBe(600);
  expect(uprightHeight(390, true)).toBe(350);
  expect(uprightHeight(300, true)).toBe(320);
  expect(uprightHeight(1024, true)).toBe(600);
});

test("the screen's height is its short side on a phone held sideways, as iOS does not say", () => {
  expect(heldScreenHeight({ width: 390, height: 844 }, 390)).toBe(844);
  expect(heldScreenHeight({ width: 390, height: 844 }, 800)).toBe(390);
  expect(heldScreenHeight({ width: 844, height: 390 }, 800)).toBe(390);
  expect(heldScreenHeight({ width: 1920, height: 1080 }, 500)).toBe(1080);
});

describe("label step", () => {
  const labels = (length: number) =>
    Array.from({ length: 9 }, (_, i) => ({ center: 40 * i, length }));

  test("keeps every label that has room", () => {
    expect(labelStep(labels(30), 8)).toBe(1);
    expect(labelStep([], 8)).toBe(1);
  });

  test("keeps evenly spaced labels when they collide", () => {
    expect(labelStep(labels(50), 8)).toBe(2);
    expect(labelStep(labels(90), 8)).toBe(3);
    expect(labelStep(labels(1000), 8)).toBe(9);
  });
});
