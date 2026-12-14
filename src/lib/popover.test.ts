import { expect, test } from "bun:test";
import { type PanelViewport, panelPlacement } from "./popover";

/** A viewport all on screen. */
const whole = (width: number, height: number): PanelViewport => ({
  width,
  height,
  top: 0,
  bottom: height,
});
const viewport = whole(1000, 800);

test("a panel opens below its button, as tall as the room there", () => {
  const button = { top: 100, bottom: 128, left: 40, right: 140 };
  expect(panelPlacement(button, viewport, "start")).toEqual({
    top: 134,
    maxHeight: 800 - 128 - 6 - 8,
    left: 40,
  });
  expect(panelPlacement({ ...button, left: 860, right: 960 }, viewport, "end")).toEqual({
    top: 134,
    maxHeight: 800 - 128 - 6 - 8,
    right: 40,
  });
});

test("a panel lines up with the other edge of its button where it would leave the viewport", () => {
  const atTheLeft = { top: 100, bottom: 128, left: 12, right: 110 };
  const placed = panelPlacement(atTheLeft, whole(560, 800), "end");
  expect(placed.left).toBe(12);
  expect(placed.right).toBeUndefined();
  const atTheRight = { top: 100, bottom: 128, left: 450, right: 550 };
  expect(panelPlacement(atTheRight, whole(560, 800), "start").right).toBe(10);
});

test("a panel with too little room on both sides takes the larger one", () => {
  const button = { top: 100, bottom: 128, left: 200, right: 300 };
  const placed = panelPlacement(button, whole(490, 800), "start");
  expect(placed.right).toBe(190);
  expect(placed.maxWidth).toBe(292);
});

test("near the bottom of the viewport a panel opens above its button", () => {
  const button = { top: 700, bottom: 728, left: 40, right: 140 };
  expect(panelPlacement(button, viewport, "start")).toEqual({
    bottom: 800 - 700 + 6,
    maxHeight: 700 - 6 - 8,
    left: 40,
  });
});

test("a panel stays below while that side has the room it needs or the most room", () => {
  const roomy = { top: 400, bottom: 428, left: 0, right: 10 };
  expect(panelPlacement(roomy, viewport, "start").top).toBe(434);
  const short = { top: 60, bottom: 88, left: 0, right: 10 };
  expect(panelPlacement(short, whole(1000, 300), "start").top).toBe(94);
});

test("on a phone a panel spans the screen, wherever its button is", () => {
  const button = { top: 100, bottom: 140, left: 300, right: 380 };
  expect(panelPlacement(button, whole(390, 800), "end")).toEqual({
    top: 146,
    maxHeight: 800 - 140 - 6 - 8,
    left: 8,
    right: 8,
    maxWidth: "none",
  });
});

test("a panel fits in the part of the viewport a phone's keyboard leaves on screen", () => {
  const button = { top: 100, bottom: 140, left: 20, right: 120 };
  const keyboard = { width: 390, height: 844, top: 0, bottom: 420 };
  expect(panelPlacement(button, keyboard, "start").maxHeight).toBe(420 - 140 - 6 - 8);
  // Scrolled down under the keyboard, the panel opens above its button, from the layout's bottom.
  const low = { top: 700, bottom: 740, left: 20, right: 120 };
  const scrolled = { width: 390, height: 844, top: 380, bottom: 800 };
  expect(panelPlacement(low, scrolled, "start")).toMatchObject({
    bottom: 844 - 700 + 6,
    maxHeight: 700 - 380 - 6 - 8,
  });
  // A button the keyboard covers opens its panel over the keyboard's top edge.
  const covered = { top: 625, bottom: 665, left: 20, right: 120 };
  const placed = panelPlacement(covered, keyboard, "start");
  expect(844 - (placed.bottom ?? 0)).toBe(420 - 6);
  expect(placed.maxHeight).toBe(420 - 6 - 8);
});
