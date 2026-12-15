/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import $ from "jquery";
import React from "react";
import controls from "./lib/controls.module.css";
import { mounted } from "./lib/refs";

/** Room kept between the menu and the edges of the viewport. */
const MENU_MARGIN_PIXELS = 8;

type ContextMenuProps = Record<never, never>;

/** Appends this owner's entries to the menu for `column` ("" when not opened on a column). */
export type ContextMenuCallback = (column: string, element: HTMLDivElement) => void;

interface ContextMenuTrigger {
  cb: ContextMenuCallback;
  owner: object;
}

interface ContextMenuState {
  visible: boolean;
  column: string;

  top: number;
  left: number;
}

/** Pure: renders of the page around it would otherwise place it again, moving it under a scrolled page. */
export class ContextMenu extends React.PureComponent<ContextMenuProps, ContextMenuState> {
  context_menu_div = React.createRef<HTMLDivElement>();
  trigger_callbacks: ContextMenuTrigger[] = [];
  trigger_callbacks_last: ContextMenuTrigger[] = [];
  constructor(props: ContextMenuProps) {
    super(props);
    this.state = {
      visible: false,
      column: "",
      top: 0,
      left: 0,
    };
    $(window).on("click", this.hide);
    document.addEventListener("keydown", this.hideOnEscape);
  }
  hide = (): void => {
    if (this.state.visible) {
      this.setState({ visible: false });
    }
  };
  private hideOnEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      this.hide();
    }
  };
  addCallback(fn: ContextMenuCallback, owner: object, priority: "normal" | "last" = "normal") {
    if (priority === "last") {
      this.trigger_callbacks_last.push({ cb: fn, owner });
    } else {
      this.trigger_callbacks.push({ cb: fn, owner });
    }
  }
  removeCallbacks(owner: object) {
    this.trigger_callbacks = this.trigger_callbacks.filter((trigger) => trigger.owner !== owner);
    this.trigger_callbacks_last = this.trigger_callbacks_last.filter(
      (trigger) => trigger.owner !== owner,
    );
  }
  /**
   * Opens the menu at a point of the page, in its parent, which is positioned.
   * It may then reach past the parent's edges to stay in the viewport.
   */
  show(pageX: number, pageY: number, column: string) {
    const parent = mounted(this.context_menu_div).parentElement;
    const offset = parent === null ? undefined : $(parent).offset();
    this.setState({
      top: pageY - 10 - (offset?.top ?? 0),
      left: pageX - 90 - (offset?.left ?? 0),
      visible: true,
      column: column,
    });
  }
  onContextMenu = (event: React.MouseEvent<HTMLDivElement>): void => {
    this.show(event.pageX, event.pageY, "");
    event.preventDefault();
    event.stopPropagation();
  };
  componentWillUnmount() {
    $(window).off("click", this.hide);
    document.removeEventListener("keydown", this.hideOnEscape);
  }
  componentDidUpdate(
    _prevProps: Readonly<ContextMenuProps>,
    prevState: Readonly<ContextMenuState>,
  ) {
    const cm = mounted(this.context_menu_div);
    cm.style.display = this.state.visible ? "block" : "none";
    cm.classList.toggle("show", this.state.visible);
    if (!this.state.visible) {
      return;
    }
    if (!prevState.visible || this.state.column !== prevState.column) {
      cm.innerHTML = "";
      this.trigger_callbacks.forEach((trigger) => {
        trigger.cb(this.state.column, cm);
      });
      this.trigger_callbacks_last.forEach((trigger) => {
        trigger.cb(this.state.column, cm);
      });
    }
    // Every opening is placed whole, before the browser paints it: the same
    // menu opened again (a long press after a tap) is placed again too.
    cm.style.top = `${this.state.top}px`;
    cm.style.left = `${this.state.left}px`;
    const rect = cm.getBoundingClientRect();
    /** How far an edge at `start` moves for `size` to fit in `room` pixels of the viewport. */
    const shift = (start: number, size: number, room: number): number =>
      Math.max(MENU_MARGIN_PIXELS, Math.min(start, room - size - MENU_MARGIN_PIXELS)) - start;
    // Not the window's inner size: a phone widens that to take in a menu past its edge.
    const viewport = document.documentElement;
    cm.style.left = `${this.state.left + shift(rect.left, rect.width, viewport.clientWidth)}px`;
    cm.style.top = `${this.state.top + shift(rect.top, rect.height, viewport.clientHeight)}px`;
  }
  render() {
    return (
      <>
        {/* Its click closes the menu, on the window; what is under the finger does not hear of it. */}
        {this.state.visible && <div className={controls.scrim} aria-hidden="true" />}
        <div
          ref={this.context_menu_div}
          className="dropdown-menu dropdown-menu-sm context-menu"
        ></div>
      </>
    );
  }
}
