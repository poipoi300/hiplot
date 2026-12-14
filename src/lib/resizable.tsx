/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import React from "react";
import _ from "underscore";
import { mounted } from "./refs";
import style from "./resizable.module.css";

interface ResizableHProps {
  initialHeight: number;
  onResize: (height: number, width: number) => void;
  minHeight: number;
  children?: React.ReactNode;

  onRemove?: () => void;
}

interface ResizableHState {
  height: number;
  width: number;
  removing: boolean;
}

export class ResizableH extends React.Component<ResizableHProps, ResizableHState> {
  div_ref = React.createRef<HTMLDivElement>();
  /**
   * The pointer dragging the bottom edge, and the height it left below the
   * plot's top, which may be less than the plot takes; null while none does.
   */
  private drag: { pointerId: number; y: number; height: number } | null = null;
  private widthObserver: ResizeObserver | null = null;

  constructor(props: ResizableHProps) {
    super(props);
    this.state = {
      width: 0,
      height: this.props.initialHeight,
      removing: false,
    };
  }
  static defaultProps = {
    minHeight: 100,
  };
  componentDidMount() {
    const frame = mounted(this.div_ref);
    this.setState({ width: frame.offsetWidth });
    // The page may resize the plot's column without resizing its window.
    this.widthObserver = new ResizeObserver(this.followWidth);
    this.widthObserver.observe(frame);
  }
  componentDidUpdate(_prevProps: Readonly<ResizableHProps>, prevState: Readonly<ResizableHState>) {
    if (prevState.height !== this.state.height || prevState.width !== this.state.width) {
      this.props.onResize(this.state.height, this.state.width);
    }
  }
  componentWillUnmount() {
    this.widthObserver?.disconnect();
    this.followWidth.cancel();
  }
  /** Gives the plot another height, as if its edge had been dragged there. */
  setHeight(height: number): void {
    this.setState({ height, removing: false });
  }
  render() {
    return (
      <div
        ref={this.div_ref}
        style={{ height: this.state.height }}
        className={`${style.resizableH} ${this.state.removing ? style.pendingDelete : ""}`}
      >
        {this.props.children}
        <div
          className={style.handle}
          data-testid="resize-handle"
          onPointerDown={this.onPointerDown}
          onPointerMove={this.onPointerMove}
          onPointerUp={this.onPointerUp}
          onPointerCancel={this.onPointerCancel}
        />
      </div>
    );
  }
  onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || this.drag !== null) {
      return;
    }
    this.drag = { pointerId: e.pointerId, y: e.clientY, height: this.state.height };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (this.drag?.pointerId !== e.pointerId) {
      return;
    }
    this.drag.height += e.clientY - this.drag.y;
    this.drag.y = e.clientY;
    this.setState({
      height: Math.max(this.props.minHeight, this.drag.height),
      removing: this.draggedShut(this.drag),
    });
  };
  onPointerCancel = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (this.drag?.pointerId === e.pointerId) {
      this.drag = null;
      this.setState({ removing: false });
    }
  };
  onPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (this.drag?.pointerId !== e.pointerId) {
      return;
    }
    const shut = this.draggedShut(this.drag);
    this.drag = null;
    this.setState({ removing: false });
    if (shut) {
      this.props.onRemove?.();
    }
  };
  /** Whether letting go would close the plot. */
  private draggedShut({ height }: { height: number }): boolean {
    return this.props.onRemove !== undefined && height < this.props.minHeight;
  }
  private followWidth = _.debounce((): void => {
    const width = this.div_ref.current?.offsetWidth;
    // A hidden plot has no width: it keeps the layout it will show again.
    if (width !== undefined && width > 0 && width !== this.state.width) {
      this.setState({ width });
    }
  }, 100);
}
