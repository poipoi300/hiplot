/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import type React from "react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import controls from "./controls.module.css";
import { COARSE_POINTER, matchesMedia } from "./media";
import style from "./popover.module.css";
import { mounted } from "./refs";

interface PopoverProps {
  /** Content of the button that opens the panel. */
  trigger: React.ReactNode;
  /** Accessible name of the panel. */
  label: string;
  /** Tooltip of the button. */
  title: string;
  /** Accessible name of the button, when its content does not read as one. */
  buttonLabel?: string;
  /** Which edge of the button the panel lines up with. */
  align: "start" | "end";
  /** Panel content; `close` closes the panel. */
  children: (close: () => void) => React.ReactNode;
  testId?: string;
}

/**
 * Where the open panel sits in the viewport, from its button's edges: below
 * the button (`top`) or above it (`bottom`), no taller than the room there.
 */
export interface PanelPlacement {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
  /** Set where the panel's own does not apply: "none" when both edges are given. */
  maxWidth?: number | "none";
  maxHeight: number;
}

/** Gap between the button and its panel. */
const PANEL_GAP_PIXELS = 6;
/** Room kept between the panel and the viewport's edge. */
const VIEWPORT_MARGIN_PIXELS = 8;
/** In a viewport narrower than this a panel takes its whole width. */
const FULL_WIDTH_VIEWPORT_PIXELS = 480;
/** The widest a panel gets beside its button, as popover.module.css sets it. */
const PANEL_MAX_WIDTH_PIXELS = 340;
/** Below the button is preferred while it has at least this much room. */
const PREFERRED_ROOM_PIXELS = 320;

/** The edge a panel lines up with, `align` while the panel fits from there, and its width. */
function panelColumn(
  button: { left: number; right: number },
  viewportWidth: number,
  align: "start" | "end",
): Pick<PanelPlacement, "left" | "right" | "maxWidth"> {
  if (viewportWidth < FULL_WIDTH_VIEWPORT_PIXELS) {
    return { left: VIEWPORT_MARGIN_PIXELS, right: VIEWPORT_MARGIN_PIXELS, maxWidth: "none" };
  }
  const room = {
    start: viewportWidth - button.left - VIEWPORT_MARGIN_PIXELS,
    end: button.right - VIEWPORT_MARGIN_PIXELS,
  };
  const other = align === "end" ? "start" : "end";
  const side = room[align] >= Math.min(PANEL_MAX_WIDTH_PIXELS, room[other]) ? align : other;
  const edge = side === "end" ? { right: viewportWidth - button.right } : { left: button.left };
  return room[side] < PANEL_MAX_WIDTH_PIXELS ? { ...edge, maxWidth: room[side] } : edge;
}

/**
 * The viewport a panel is placed in: the layout viewport's size, which fixed
 * elements are placed against, and the part of it on screen, from `top` to
 * `bottom`, which a phone's keyboard shortens without resizing the layout.
 */
export interface PanelViewport {
  width: number;
  height: number;
  top: number;
  bottom: number;
}

/** The viewport of the page now (see `PanelViewport`). */
function pageViewport(): PanelViewport {
  const { clientWidth: width, clientHeight: height } = document.documentElement;
  const visual = window.visualViewport;
  // Browsers before 2019 have no visual viewport: their keyboards resize the layout.
  if (visual === null) {
    return { width, height, top: 0, bottom: height };
  }
  return { width, height, top: visual.offsetTop, bottom: visual.offsetTop + visual.height };
}

/**
 * Where a panel opens from a button at `button`: below it while the part of
 * the viewport on screen has room there, else on the side with more room.
 * The panel stays in that part, also from a button a keyboard covers.
 */
export function panelPlacement(
  button: { top: number; bottom: number; left: number; right: number },
  viewport: PanelViewport,
  align: "start" | "end",
): PanelPlacement {
  const onScreen = (y: number): number => Math.max(viewport.top, Math.min(viewport.bottom, y));
  const [top, bottom] = [onScreen(button.top), onScreen(button.bottom)];
  const below = viewport.bottom - bottom - PANEL_GAP_PIXELS - VIEWPORT_MARGIN_PIXELS;
  const above = top - viewport.top - PANEL_GAP_PIXELS - VIEWPORT_MARGIN_PIXELS;
  const column = panelColumn(button, viewport.width, align);
  if (below >= PREFERRED_ROOM_PIXELS || below >= above) {
    return { top: bottom + PANEL_GAP_PIXELS, maxHeight: below, ...column };
  }
  return {
    bottom: viewport.height - top + PANEL_GAP_PIXELS,
    maxHeight: above,
    ...column,
  };
}

/**
 * A button that opens a panel below it, or above it near the bottom of the
 * viewport. The panel is fixed to the viewport, so a toolbar that clips its
 * content (the header row) cannot clip it. It closes on Escape (focus
 * returns to the button), on a pointer press outside it, when the page
 * scrolls or changes width under it, and from its content. A finger's press
 * outside it only closes it: what is under the finger does not hear of it.
 */
export function Popover({
  trigger,
  label,
  title,
  buttonLabel,
  align,
  children,
  testId,
}: PopoverProps): React.ReactElement {
  const [placement, setPlacement] = useState<PanelPlacement | null>(null);
  const open = placement !== null;
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** Where the button was when the panel opened, which the panel is placed from. */
  const anchorRef = useRef<{ top: number; left: number } | null>(null);
  const panelId = useId();
  const openPanel = useCallback((): void => {
    const button = mounted(buttonRef);
    const rect = button.getBoundingClientRect();
    anchorRef.current = { top: rect.top, left: rect.left };
    setPlacement(panelPlacement(rect, pageViewport(), align));
  }, [align]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        setPlacement(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setPlacement(null);
        buttonRef.current?.focus();
      }
    };
    // A scroll closes the panel once it moves the button away from it. Scroll
    // events arrive a frame late: one from before the panel opened, or from
    // inside it (a long column list), leaves the button where it was.
    const onScroll = (): void => {
      const anchor = anchorRef.current;
      const rect = buttonRef.current?.getBoundingClientRect();
      if (
        anchor !== null &&
        rect !== undefined &&
        Math.abs(rect.top - anchor.top) < 0.5 &&
        Math.abs(rect.left - anchor.left) < 0.5
      ) {
        return;
      }
      // A phone scrolls a field that its keyboard would cover into view: the panel follows it.
      const typing =
        matchesMedia(COARSE_POINTER) &&
        document.activeElement !== buttonRef.current &&
        rootRef.current?.contains(document.activeElement) === true;
      if (typing) {
        openPanel();
        return;
      }
      setPlacement(null);
    };
    // A phone's keyboard, opened by a field in the panel, only takes height,
    // of the layout or of the part of it on screen: the panel stays, in the
    // room that is left.
    const width = window.innerWidth;
    const onResize = (): void => {
      if (window.innerWidth === width) {
        openPanel();
      } else {
        setPlacement(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    // The part on screen also pans over the layout, as the page scrolls under a keyboard.
    window.visualViewport?.addEventListener("resize", onResize);
    window.visualViewport?.addEventListener("scroll", onResize);
    return () => {
      window.visualViewport?.removeEventListener("resize", onResize);
      window.visualViewport?.removeEventListener("scroll", onResize);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, openPanel]);

  return (
    <div className={style.anchor} ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={controls.button}
        title={title}
        aria-label={buttonLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-testid={testId}
        onClick={() => (open ? setPlacement(null) : openPanel())}
      >
        {trigger}
      </button>
      {placement !== null && (
        <>
          <div className={controls.scrim} onClick={() => setPlacement(null)} aria-hidden="true" />
          <div
            id={panelId}
            role="dialog"
            aria-label={label}
            className={style.panel}
            style={placement}
          >
            {children(() => setPlacement(null))}
          </div>
        </>
      )}
    </div>
  );
}
