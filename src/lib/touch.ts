/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

/** How far a finger wanders before its direction counts. */
export const TOUCH_SLOP_PIXELS = 6;

/** What a touch is for: dragging what is under it, or scrolling the page past it. */
export type TouchIntent = "drag" | "scroll";

/**
 * The intent of a touch that moved by `along` in the direction its target is
 * dragged in, and by `across` in the other one, which scrolls; null while it
 * moved too little to tell.
 */
export function touchIntent(along: number, across: number): TouchIntent | null {
  if (Math.hypot(along, across) < TOUCH_SLOP_PIXELS) {
    return null;
  }
  return Math.abs(along) > Math.abs(across) ? "drag" : "scroll";
}

/**
 * Calls `onTap` when one finger touches `element` and lifts where it came
 * down. A finger that wandered off in between, even back to where it started,
 * was scrolling; with a second one it was zooming the page.
 */
export function listenTaps(
  element: SVGElement,
  onTap: (touch: Touch, event: TouchEvent) => void,
): void {
  let start: { identifier: number; x: number; y: number } | null = null;
  const still = (touch: Touch): boolean =>
    start !== null &&
    touch.identifier === start.identifier &&
    touchIntent(touch.clientX - start.x, touch.clientY - start.y) === null;
  const onStart = (event: TouchEvent): void => {
    const touch = event.changedTouches[0];
    start =
      event.touches.length === 1
        ? { identifier: touch.identifier, x: touch.clientX, y: touch.clientY }
        : null;
  };
  const onMove = (event: TouchEvent): void => {
    if (event.touches.length > 1 || !still(event.changedTouches[0])) {
      start = null;
    }
  };
  const onEnd = (event: TouchEvent): void => {
    const touch = event.changedTouches[0];
    const tapped = event.touches.length === 0 && still(touch);
    start = null;
    if (tapped) {
      onTap(touch, event);
    }
  };
  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: true });
  element.addEventListener("touchend", onEnd, { passive: false });
  element.addEventListener("touchcancel", () => {
    start = null;
  });
}

/**
 * Splits the touches on a plot that is dragged in both directions between the
 * plot and the page. Sideways ones go to the plot's own touch listeners; ones
 * that set out up or down are kept from them and scroll the page. It decides
 * once per touch, by its first finger.
 */
export class ScrollGate {
  private touch: { startX: number; startY: number; x: number; intent: TouchIntent | null } | null =
    null;

  /** Stands before the touch listeners of `plot`, whose content takes the touches. */
  guard(plot: SVGElement): void {
    plot.addEventListener("touchstart", this.onStart, { capture: true, passive: true });
    plot.addEventListener("touchmove", this.onMove, { capture: true, passive: true });
  }

  /** Whether the latest touch, whose end the plot still hears, scrolled the page. */
  get scrolled(): boolean {
    return this.touch?.intent === "scroll";
  }

  /** Where the latest touch started and got to across the screen, when it went to the plot. */
  get dragged(): { from: number; to: number } | null {
    return this.touch?.intent === "drag" ? { from: this.touch.startX, to: this.touch.x } : null;
  }

  private onStart = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      return;
    }
    const { clientX, clientY } = event.touches[0];
    this.touch = { startX: clientX, startY: clientY, x: clientX, intent: null };
  };

  private onMove = (event: TouchEvent): void => {
    const { touch } = this;
    // Null for a finger that was down before the plot was drawn: the plot did not hear it either.
    if (touch === null) {
      return;
    }
    const { clientX, clientY } = event.touches[0];
    touch.x = clientX;
    touch.intent ??= touchIntent(clientX - touch.startX, clientY - touch.startY);
    if (touch.intent !== "drag") {
      event.stopImmediatePropagation();
    }
  };
}
