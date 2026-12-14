/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { touchIntent } from "../lib/touch";
import type { AxesDirection } from "./axesdirection";

/**
 * One-finger gestures on the brush band of an axis. The first few pixels
 * decide what a touch is: along the axis it brushes, and the page stops
 * scrolling for it; across the axis it is left to the browser, which scrolls.
 * A touch that does neither before it lifts is a tap. A second finger, or the
 * browser taking the touch over, calls the gesture off.
 */

export interface AxisTouchHandlers {
  /** Which way the axis runs on screen. */
  direction(): AxesDirection;
  /** A touch's position along the axis, in plot coordinates. */
  position(touch: Touch): number;
  /** The touch brushes: it started at `y` along the axis. A `move` follows. */
  start(y: number): void;
  move(y: number): void;
  end(): void;
  /** The gesture was called off after `start`: what it changed must be undone. */
  cancel(): void;
  tap(y: number): void;
}

interface TouchSession {
  identifier: number;
  /** Where it started: on screen, since scrolling moves the axis, and along the axis. */
  clientX: number;
  clientY: number;
  y: number;
  brushing: boolean;
}

/**
 * Listens on `band` for the touches described above. The listeners go with
 * the element: a touch that outlives the band is dropped without a word, so
 * whoever removes the band undoes the gesture it was making.
 */
export function listenAxisTouches(band: SVGElement, handlers: AxisTouchHandlers): void {
  let session: TouchSession | null = null;
  /** Ends the session, with nothing left listening for a second finger; null when none is open. */
  const close = (): TouchSession | null => {
    const closed = band.isConnected ? session : null;
    session = null;
    band.ownerDocument.removeEventListener("touchstart", onAnyStart, true);
    return closed;
  };
  const callOff = (): void => {
    if (close()?.brushing === true) {
      handlers.cancel();
    }
  };
  // A second finger may come down anywhere, where the band would not hear of it.
  const onAnyStart = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      callOff();
    }
  };
  const ofSession = (touches: TouchList): Touch | undefined =>
    Array.from(touches).find((touch) => touch.identifier === session?.identifier);
  const intentOf = (from: TouchSession, touch: Touch) => {
    const [dx, dy] = [touch.clientX - from.clientX, touch.clientY - from.clientY];
    return handlers.direction() === "horizontal" ? touchIntent(dx, dy) : touchIntent(dy, dx);
  };

  const onStart = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      return;
    }
    const touch = event.changedTouches[0];
    const { identifier, clientX, clientY } = touch;
    session = { identifier, clientX, clientY, y: handlers.position(touch), brushing: false };
    band.ownerDocument.addEventListener("touchstart", onAnyStart, { capture: true, passive: true });
  };
  const onMove = (event: TouchEvent): void => {
    const touch = ofSession(event.changedTouches);
    if (session === null || touch === undefined) {
      return;
    }
    if (!band.isConnected) {
      close();
      return;
    }
    if (!session.brushing) {
      const intent = intentOf(session, touch);
      if (intent === null) {
        return;
      }
      // Not cancelable: the browser scrolls with this touch already.
      if (intent === "scroll" || !event.cancelable) {
        close();
        return;
      }
      session.brushing = true;
      handlers.start(session.y);
    }
    // Safari ignores touch-action inside an SVG: this keeps it from scrolling.
    event.preventDefault();
    handlers.move(handlers.position(touch));
  };
  const onEnd = (event: TouchEvent): void => {
    const touch = ofSession(event.changedTouches);
    if (touch === undefined) {
      return;
    }
    const ended = close();
    if (ended === null) {
      return;
    }
    // No mouse events follow a touch that was handled here.
    event.preventDefault();
    if (ended.brushing) {
      handlers.end();
      return;
    }
    // Browsers keep a short move to themselves: it shows only in where the touch ends.
    const intent = intentOf(ended, touch);
    if (intent === null) {
      handlers.tap(ended.y);
    } else if (intent === "drag") {
      handlers.start(ended.y);
      handlers.move(handlers.position(touch));
      handlers.end();
    }
  };
  band.addEventListener("touchstart", onStart, { passive: true });
  band.addEventListener("touchmove", onMove, { passive: false });
  band.addEventListener("touchend", onEnd, { passive: false });
  band.addEventListener("touchcancel", callOff);
}
