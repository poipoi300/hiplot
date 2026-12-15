/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/**
 * Which way the axes run. Vertical axes stand side by side, as parallel plots
 * usually are. Horizontal axes are stacked down the page, for plots too
 * narrow for that: each axis gets the whole width, and scrolling a phone's
 * page (up and down) never runs along an axis, where a drag brushes.
 *
 * Everything is laid out and drawn in plot coordinates, x across the axes and
 * y along them from the high end of an upright axis. Horizontal axes are that
 * same picture turned a quarter clockwise on screen, so high values are on
 * the right and the first axis is on top; only text is turned back.
 */
export type AxesDirection = "vertical" | "horizontal";

/** The direction picked by hand, or "auto" to follow the width of the plot. */
export type AxesChoice = AxesDirection | "auto";

/** Plots narrower than this stack their axes: phones held upright, narrow columns. */
export const NARROW_PLOT_PIXELS = 640;
/**
 * How much wider a narrow plot gets before it counts as wide: more than a
 * scrollbar, which the page gains or loses with the height of the plot.
 */
const WIDENING_PIXELS = 24;

/** Whether a plot of `width` pixels is too narrow for vertical axes, after one that was or not. */
export const isNarrowPlot = (width: number, wasNarrow: boolean): boolean =>
  width < NARROW_PLOT_PIXELS + (wasNarrow ? WIDENING_PIXELS : 0);

export const isAxesChoice = (value: unknown): value is AxesChoice =>
  value === "auto" || value === "vertical" || value === "horizontal";

export const axesDirection = (choice: AxesChoice, narrow: boolean): AxesDirection => {
  if (choice !== "auto") {
    return choice;
  }
  return narrow ? "horizontal" : "vertical";
};

/**
 * What picking `direction` means: "auto" when the plot would choose it
 * anyway, so that turning the phone still turns the axes.
 */
export const axesChoice = (direction: AxesDirection, narrow: boolean): AxesChoice =>
  direction === axesDirection("auto", narrow) ? "auto" : direction;

/** Margins around the axes in plot coordinates: top, right, bottom, left. */
export type PlotMargins = readonly [number, number, number, number];

export const PLOT_MARGINS: Record<AxesDirection, PlotMargins> = {
  vertical: [120, 5, 15, 35],
  horizontal: [20, 4, 20, 8],
};

/**
 * Horizontal axes, in pixels down the page: room above the first axis for its
 * title and the tags a finger pushes up, below the last one for its labels,
 * and between two axes at least enough for the title and labels they share.
 */
const FIRST_AXIS_ROOM = 46;
const LAST_AXIS_ROOM = 38;
/** What the plot takes beside the room between its axes. */
const STACKED_FIXED_ROOM =
  PLOT_MARGINS.horizontal[3] + FIRST_AXIS_ROOM + LAST_AXIS_ROOM + PLOT_MARGINS.horizontal[1];
const MIN_AXIS_PITCH = 60;
const COMFORTABLE_AXIS_PITCH = 72;

export interface AxesLayout {
  /** Where the first axis goes, after the margin. */
  first: number;
  /** Distance between two axes. */
  spacing: number;
  /** Length of the whole plot across its axes, margins included. */
  contentWidth: number;
}

/** Stacks `count` horizontal axes over `length` pixels, scrolling when they need more. */
export function stackedLayout(count: number, length: number): AxesLayout {
  const spacing =
    count <= 1 ? 0 : Math.max(MIN_AXIS_PITCH, (length - STACKED_FIXED_ROOM) / (count - 1));
  return {
    first: FIRST_AXIS_ROOM,
    spacing,
    contentWidth: Math.max(length, Math.ceil(STACKED_FIXED_ROOM + spacing * (count - 1))),
  };
}

/** Share of the screen's height that stacked axes may take before they scroll. */
const STACKED_SCREEN_SHARE = 0.72;
const MIN_STACKED_HEIGHT = 260;

/** Height of a plot of `count` stacked axes: comfortable, within a share of the screen. */
export function stackedHeight(count: number, screenHeight: number): number {
  const comfortable = STACKED_FIXED_ROOM + COMFORTABLE_AXIS_PITCH * Math.max(0, count - 1);
  const cap = Math.round(screenHeight * STACKED_SCREEN_SHARE);
  return Math.max(MIN_STACKED_HEIGHT, Math.min(comfortable, cap));
}

/** Height of a plot with vertical axes where nothing calls for another. */
export const UPRIGHT_HEIGHT = 600;
const MIN_UPRIGHT_HEIGHT = 320;
/** Room left beside an upright plot for a finger to scroll the page with. */
const PAGE_GRIP_PIXELS = 40;

/**
 * Height of a plot with vertical axes. On a touch screen it leaves part of
 * the screen free: a drag along a vertical axis brushes, so a plot filling a
 * phone held sideways would leave little to scroll the page with.
 */
export function uprightHeight(screenHeight: number, touch: boolean): number {
  if (!touch) {
    return UPRIGHT_HEIGHT;
  }
  return Math.max(MIN_UPRIGHT_HEIGHT, Math.min(UPRIGHT_HEIGHT, screenHeight - PAGE_GRIP_PIXELS));
}

/**
 * The height there is for a plot of `plotWidth`: its window's, and at most the
 * screen's as it is held. iOS reports the sides of an upright phone however
 * it is turned: a plot wider than such a screen is on one held sideways.
 */
export function heldScreenHeight(
  screen: { width: number; height: number },
  windowHeight: number,
  plotWidth: number,
): number {
  const held =
    screen.width < screen.height && plotWidth > screen.width ? screen.width : screen.height;
  return Math.min(held, windowHeight);
}

/** A run of text along an axis: where its center is, and its length. */
export interface LabelRun {
  center: number;
  length: number;
}

/**
 * The smallest step such that every step-th of `labels`, in order along their
 * axis, stays `gap` pixels clear of the next one kept.
 */
export function labelStep(labels: ReadonlyArray<LabelRun>, gap: number): number {
  const clear = (step: number): boolean => {
    for (let index = step; index < labels.length; index += step) {
      const [a, b] = [labels[index - step], labels[index]];
      if (Math.abs(b.center - a.center) < (a.length + b.length) / 2 + gap) {
        return false;
      }
    }
    return true;
  };
  let step = 1;
  while (!clear(step)) {
    step += 1;
  }
  return step;
}
