/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/** How far a finger wanders before its direction counts. */
export const TOUCH_SLOP_PIXELS = 6;

/**
 * Which way a touch set out that moved by `across` and `along` something it
 * can drag: along it, or across it, which is left to scrolling; null while
 * that is open.
 */
export function touchIntent(across: number, along: number): "along" | "across" | null {
  if (Math.hypot(across, along) < TOUCH_SLOP_PIXELS) {
    return null;
  }
  return Math.abs(along) > Math.abs(across) ? "along" : "across";
}

/**
 * Lets a finger scroll the page over a plot that is dragged in both
 * directions: a touch that sets out sideways reaches the plot's own touch
 * listeners, one that sets out up or down does not and scrolls. `scrolled`
 * says so of the latest touch, whose end the plot still hears.
 */
export class ScrollGate {
  private start: { x: number; y: number } | null = null;
  private intent: "along" | "across" | null = null;

  constructor(plot: HTMLElement) {
    plot.addEventListener("touchstart", this.onStart, { capture: true, passive: true });
    plot.addEventListener("touchmove", this.onMove, { capture: true, passive: true });
  }

  get scrolled(): boolean {
    return this.intent === "across";
  }

  private onStart = (event: TouchEvent): void => {
    const touch = event.touches[0];
    this.start = { x: touch.clientX, y: touch.clientY };
    this.intent = null;
  };

  private onMove = (event: TouchEvent): void => {
    if (this.start === null) {
      throw new Error("A touch moved before it started");
    }
    const touch = event.touches[0];
    this.intent ??= touchIntent(touch.clientY - this.start.y, touch.clientX - this.start.x);
    if (this.intent !== "along") {
      event.stopImmediatePropagation();
    }
  };
}
