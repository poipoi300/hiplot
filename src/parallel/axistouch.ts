/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { touchIntent } from "../lib/touch";

/**
 * One-finger gestures on the brush band of an axis. The first few pixels
 * decide what a touch is: along the axis it brushes, and the page stops
 * scrolling for it; across the axis it is left to the browser, which scrolls.
 * A touch that does neither before it lifts is a tap. A second finger, or the
 * browser taking the touch over, calls the gesture off.
 */

/** A position in plot coordinates: x across the axes, y along them. */
export interface PlotPoint {
  x: number;
  y: number;
}

export interface AxisTouchHandlers {
  /** The touch brushes: it started at `y` along the axis. */
  start(y: number): void;
  move(y: number): void;
  end(): void;
  /** The gesture was called off after `start`: what it changed must be undone. */
  cancel(): void;
  tap(y: number): void;
}

interface TouchSession {
  identifier: number;
  origin: PlotPoint;
  brushing: boolean;
}

/**
 * Listens on `band` for the touches described above; `locate` gives a touch's
 * position in plot coordinates. The listeners go with the element.
 */
export function listenAxisTouches(
  band: SVGElement,
  locate: (touch: Touch) => PlotPoint,
  handlers: AxisTouchHandlers,
): void {
  let session: TouchSession | null = null;
  /** Takes the session over, with nothing left listening for a second finger. */
  const close = (): TouchSession | null => {
    const closed = session;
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

  const onStart = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      return;
    }
    const touch = event.changedTouches[0];
    session = { identifier: touch.identifier, origin: locate(touch), brushing: false };
    band.ownerDocument.addEventListener("touchstart", onAnyStart, { capture: true, passive: true });
  };
  const onMove = (event: TouchEvent): void => {
    const touch = ofSession(event.changedTouches);
    if (session === null || touch === undefined) {
      return;
    }
    const { x, y } = locate(touch);
    if (!session.brushing) {
      const intent = touchIntent(x - session.origin.x, y - session.origin.y);
      if (intent === null) {
        return;
      }
      if (intent === "across") {
        close();
        return;
      }
      session.brushing = true;
      handlers.start(session.origin.y);
    }
    // Safari ignores touch-action inside an SVG: this keeps it from scrolling.
    event.preventDefault();
    handlers.move(y);
  };
  const onEnd = (event: TouchEvent): void => {
    if (ofSession(event.changedTouches) === undefined) {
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
    } else {
      handlers.tap(ended.origin.y);
    }
  };
  band.addEventListener("touchstart", onStart, { passive: true });
  band.addEventListener("touchmove", onMove, { passive: false });
  band.addEventListener("touchend", onEnd, { passive: false });
  band.addEventListener("touchcancel", callOff);
}
