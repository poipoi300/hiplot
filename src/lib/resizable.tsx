/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import $ from "jquery";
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
  internalHeight: number;
  removing: boolean;
}

export class ResizableH extends React.Component<ResizableHProps, ResizableHState> {
  div_ref = React.createRef<HTMLDivElement>();
  /** Where the pointer dragging the bottom edge was last; null while none does. */
  m_pos: number | null = null;

  constructor(props: ResizableHProps) {
    super(props);
    this.state = {
      width: 0,
      height: this.props.initialHeight,
      internalHeight: this.props.initialHeight,
      removing: false,
    };
  }
  static defaultProps = {
    minHeight: 100,
  };
  componentDidMount() {
    $(window).on("resize", this.onWindowResize);
    const parent = mounted(this.div_ref).parentElement;
    if (parent === null) {
      throw new Error("ResizableH must be mounted inside a parent element");
    }
    this.setState({ width: parent.offsetWidth });
  }
  componentDidUpdate(_prevProps: Readonly<ResizableHProps>, prevState: Readonly<ResizableHState>) {
    if (prevState.height !== this.state.height || prevState.width !== this.state.width) {
      this.props.onResize(this.state.height, this.state.width);
    }
  }
  componentWillUnmount() {
    $(window).off("resize", this.onWindowResize);
    this.onWindowResize.cancel();
  }
  /** Gives the plot another height, as if its edge had been dragged there. */
  setHeight(height: number): void {
    this.setState({ height, internalHeight: height, removing: false });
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
    if (e.button !== 0) {
      return;
    }
    this.m_pos = e.clientY;
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (this.m_pos === null) {
      return;
    }
    const dy = e.clientY - this.m_pos;
    this.m_pos = e.clientY;
    if (dy !== 0) {
      const internalHeight = this.state.internalHeight + dy;
      this.setState({
        height: Math.max(this.props.minHeight, internalHeight),
        internalHeight: internalHeight,
        removing: this.props.onRemove !== undefined && internalHeight < this.props.minHeight,
      });
    }
  };
  onPointerCancel = (): void => {
    this.m_pos = null;
    this.setState({ removing: false });
  };
  onPointerUp = (): void => {
    if (this.m_pos === null) {
      return;
    }
    this.m_pos = null;
    if (this.props.onRemove && this.state.removing) {
      this.props.onRemove();
    }
  };
  onWindowResize = _.debounce(() => {
    if (this.div_ref.current) {
      this.setState({ width: this.div_ref.current.offsetWidth });
    }
  }, 100);
}
