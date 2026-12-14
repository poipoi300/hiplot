/*
 * Copyright (c) Facebook, Inc. and its affiliates.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

// This file is largely inspired from the snippet by Kai Chang
// available in http://bl.ocks.org/syntagmatic/3150059

import * as d3 from "d3";
import $ from "jquery";
import React from "react";
import { createPortal } from "react-dom";
import _ from "underscore";
import {
  anyOfRanges,
  type Filter,
  type FilterRange,
  FilterType,
  isLassoSelection,
} from "../filters";
import style from "../hiplot.module.css";
import {
  create_d3_scale,
  type ParamDef,
  type ParamScale,
  type ScaleDomainRange,
  scale_pixels_range,
} from "../infertypes";
import type { RGB } from "../lib/colors";
import { ColumnPicker, type PickableColumn } from "../lib/columnpicker";
import controls from "../lib/controls.module.css";
import { snapTextsToDevicePixels } from "../lib/crisptext";
import { d3_scale_categorical_ordered } from "../lib/d3_scales";
import { labelTextFromHtml } from "../lib/escape";
import { CHEVRON } from "../lib/icons";
import { COARSE_POINTER, matchesMedia } from "../lib/media";
import { Popover } from "../lib/popover";
import { mounted } from "../lib/refs";
import { ResizableH } from "../lib/resizable";
import { isNumber, isStringArray, readState } from "../lib/savedstate";
import { listenTaps } from "../lib/touch";
import type { HiPlotPluginData } from "../plugin";
import { type Datapoint, ParamType } from "../types";
import { HorizontalAutoscroll } from "./autoscroll";
import {
  type AxesChoice,
  type AxesDirection,
  type AxesLayout,
  axesChoice,
  axesDirection,
  heldScreenHeight,
  isAxesChoice,
  isNarrowPlot,
  labelStep,
  PLOT_MARGINS,
  type PlotMargins,
  stackedHeight,
  stackedLayout,
  UPRIGHT_HEIGHT,
  uprightHeight,
} from "./axesdirection";
import {
  type AxisStyle,
  type AxisValue,
  axisLineOffset,
  columnAxis,
  columnAxisStyle,
  formatTimestamp,
  tickCountFor,
  valueFormatter,
} from "./axisformat";
import { listenAxisTouches } from "./axistouch";
import { BrushSelection, type SelectionResult } from "./brush_selection";
import {
  type AxisBrush,
  type BrushPart,
  brushesAfterClick,
  brushPartAt,
  coversWholeAxis,
  type DrawnBrush,
  edgeBands,
  intervalPixels,
  isSavedBrushes,
  isSavedPositions,
  MOUSE_EDGE_REACH,
  mergeBrushes,
  type PixelSpan,
  pixelInterval,
  resizedInterval,
  type SavedBrushes,
  savedBrushFor,
  savedBrushIntervals,
  TOUCH_EDGE_REACH,
} from "./brushes";
import { categoryTagTexts, placeBrushTags, type TagTexts } from "./brushtags";
import { ContinuousRenderer } from "./continuous_renderer";
import type { ContinuousImage } from "./continuous_types";
import { categoryIndices, countByCategory, type FlowAxis, flowAxes } from "./flow";
import { LineGeometry } from "./geometry";
import { defaultHiddenColumns } from "./hidden";
import { type ColorOrientation, colorOrientation, NO_ORIENTATION } from "./orientation";
import pstyle from "./parallel.module.css";
import {
  continuousRendering,
  DraftPolicy,
  FramePerformance,
  isRenderQuality,
  RENDER_QUALITIES,
  type RenderQuality,
} from "./performance";
import type { ContinuousMetrics } from "./render_types";
import { RenderWorker, type WorkerFrame } from "./render_worker";
import type { AxisSelection } from "./selection";
import type { BrushVersion } from "./selection_delta";
import { monotoneSlope, SPLINE_HANDLE, splineParameter, splineY } from "./spline";
import {
  type FinishedFrame,
  type LineColors,
  type LineFocus,
  type LineFrame,
  WebGLLineRenderer,
} from "./webgl";
import { blockLayerBytes, blocksFit } from "./webgl_blocks";

interface ParallelPlotState {
  height: number;
  width: number;
  order: Array<string>;
  hide: Set<string>;
  /** Axes flipped by hand to high values at the bottom; they override the color orientation. */
  invert: Set<string>;
  /** Axes flipped by hand to high values at the top; they override the color orientation. */
  upright: Set<string>;
  dimensions: Array<string>;
  /** Which way the axes run, as picked; "auto" follows the plot's width. */
  axes: AxesChoice;
  /** Whether the plot is too narrow for vertical axes and a full toolbar. */
  narrow: boolean;
  lineShape: LineShape;
  /** Exact or bounded all-row density rendering (see performance.ts). */
  renderQuality: RenderQuality;
  /** Whether measured frames are slow, which the "auto" quality follows. */
  slowFrames: boolean;
  /** Whether any axis is brushed, which enables "Reset brushes". */
  brushed: boolean;
  /** The line under the pointer and where its tooltip goes. */
  hover: { x: number; y: number; text: string } | null;

  dragging: { col: string; pos: number; origin: number; dragging: boolean } | null;
}

interface PPlotInternal {
  /** Draws the axes anew; true when their widest label moved them: the lines must follow. */
  redraw_axis: () => boolean;
  /**
   * Recomputes the selection from the brushes; `publish` hands it to HiPlot.
   * Resolves once the selection is drawn, or replaced by a newer one.
   */
  brush: (publish: boolean) => Promise<void>;
}

// DISPLAYS_DATA_DOC_BEGIN
// Corresponds to values in the dict of `exp.display_data(hip.Displays.PARALLEL_PLOT)`
export interface ParallelPlotDisplayData {
  // Ordering of the columns
  order?: Array<string>;

  // Hidden columns, that won't appear in the parallel plot
  // NOTE: Categorical columns with more than `categoricalMaximumValues` distinct values will be hidden
  // NOTE: Columns with a single value won't appear either unless you provide a min/max
  //       eg: `exp.parameters_definition["column_name"].force_range(0, 100)`
  // NOTE: `uid` is hidden too unless `order` lists it; the Columns menu shows it
  hide?: Array<string>;

  // These columns will be inverted (higher values are below). Other axes put
  // the values that come with high colors at the top, as do the categories of
  // categorical axes, when the color column is numeric.
  invert?: Array<string>;

  // Categorical columns with more distinct values that this won't be displayed
  categoricalMaximumValues: number;
}
// DISPLAYS_DATA_DOC_END

export interface ParallelPlotData extends HiPlotPluginData, ParallelPlotDisplayData {}

/**
 * A brush gesture on one axis: drawing a new brush from an empty part of the
 * axis, moving a brush by its band, or resizing it by its top or bottom edge.
 */
interface BrushGesture {
  dimension: string;
  kind: "create" | "move" | "top" | "bottom";
  /** The brush the gesture draws or changes. */
  brushId: number;
  /** Where the pointer started, in axis pixels; it may be past the end of the axis. */
  origin: number;
  /** The span of the brush when the gesture started; null for a new brush. */
  initial: PixelSpan | null;
  /** The brushes of the axis when the gesture started. */
  before: ReadonlyArray<AxisBrush>;
  /** Whether the pointer has moved past the click tolerance; a finger always has. */
  moved: boolean;
  /** Made with a finger, which covers what it points at. */
  touch: boolean;
}

/** Whether an element is a brush overlay or resize handle, where brushes are drawn or resized. */
function onBrushControl(target: EventTarget): boolean {
  return (
    target instanceof Element &&
    target.closest(".pplot-brush") !== null &&
    !target.classList.contains("selection")
  );
}

/** What a brush selects on one axis, as a value range; null when it selects no category. */
function brushRange(dimension: string, range: ScaleDomainRange): FilterRange | null {
  if (range.type === ParamType.CATEGORICAL) {
    if (range.values.length === 0) {
      return null;
    }
    return {
      col: dimension,
      type: range.type,
      min: range.values[0],
      max: range.values[range.values.length - 1],
      values: range.values,
    };
  }
  return {
    col: dimension,
    type: range.type,
    min: Math.min(...range.range),
    max: Math.max(...range.range),
    include_infnans: range.include_infnans,
  };
}

interface AxisPixels {
  x: number;
  pixels: Float32Array;
}

/** A line's position on one axis; y is NaN where the row has no value. */
interface LinePoint {
  x: number;
  y: number;
}

/**
 * Right-click opens the column menu over axes; elsewhere over the plot it
 * opens nothing, rather than the browser's menu.
 */
const preventNativeMenu = (event: MouseEvent): void => event.preventDefault();

/** Length of the horizontal stub at each end of a line, and around missing values. */
const STUB_PIXELS = 15;

/**
 * Adds one line to the current path: monotone spline or straight segments
 * between axes, a horizontal stub at each end, and a break around missing
 * values. The WebGL renderer draws the same shape.
 */
function traceLine(
  ctx: CanvasRenderingContext2D,
  points: ReadonlyArray<LinePoint>,
  curved: boolean,
): void {
  let previous: { x: number; y: number; slope: number } | null = null;
  for (let index = 0; index < points.length; ++index) {
    const point = points[index];
    if (Number.isNaN(point.y)) {
      if (previous !== null) {
        ctx.lineTo(previous.x + STUB_PIXELS, previous.y);
      }
      previous = null;
      continue;
    }
    const before = points[index - 1] ?? { x: Number.NaN, y: Number.NaN };
    const after = points[index + 1] ?? { x: Number.NaN, y: Number.NaN };
    const slope = curved
      ? monotoneSlope(before.x, before.y, point.x, point.y, after.x, after.y)
      : 0;
    if (previous === null) {
      ctx.moveTo(point.x - STUB_PIXELS, point.y);
      ctx.lineTo(point.x, point.y);
    } else if (curved) {
      const handle = SPLINE_HANDLE * (point.x - previous.x);
      ctx.bezierCurveTo(
        previous.x + handle,
        previous.y + handle * previous.slope,
        point.x - handle,
        point.y - handle * slope,
        point.x,
        point.y,
      );
    } else {
      ctx.lineTo(point.x, point.y);
    }
    previous = { x: point.x, y: point.y, slope };
  }
  if (previous !== null) {
    ctx.lineTo(previous.x + STUB_PIXELS, previous.y);
  }
}

/** Adds one row's line to the current path, from cached pixels. */
function traceRow(
  ctx: CanvasRenderingContext2D,
  axes: ReadonlyArray<AxisPixels>,
  row: number,
  curved: boolean,
): void {
  traceLine(
    ctx,
    axes.map((axis) => ({ x: axis.x, y: axis.pixels[row] })),
    curved,
  );
}

/** Axis titles: angle, start offset from the axis top, and longest drawn length. */
const TITLE_ANGLE_DEGREES = 35;
const TITLE_START_X = 4;
const TITLE_START_Y = -18;
const TITLE_MAX_PIXELS = 150;
/** The band around a title that takes the pointer: its height, and its reach past the text. */
const TITLE_HIT_HEIGHT = 22;
const TITLE_HIT_PADDING = 6;
/** The drag grip sits between the axis top and its title. */
const GRIP_OFFSET_Y = -9;
/** Width of the band brushes are drawn in, centred on the axis line. */
const BRUSH_WIDTH = 38;
/** The bar that shows a finger where a brush edge is held: its thickness and length. */
const EDGE_GRIP_THICKNESS = 4;
const EDGE_GRIP_LENGTH = 18;
/** The cross of a picked brush, and how far along the axis a tap still hits it. */
const REMOVE_RADIUS = 10;
const REMOVE_TAP_REACH = 20;
/** A tap this close to a brush is on it; farther, it is beside it. */
const TAP_REACH = { outside: 10, inside: 0 };
/** Between a fingertip on the axis and the tags it pushes aside. */
const FINGER_CLEARANCE = 26;
/**
 * A press that moves less than this is a click: on a brush, it removes the
 * brush; elsewhere on the axis, every brush of the axis.
 */
const BRUSH_CLICK_PIXELS = 2;
/**
 * A pointer resting this long on an axis's brush band is likely to brush it
 * next: its blocks are drawn ahead (see prepareBrushFocus). Shorter, a
 * pointer crossing several axes on its way would draw each one's blocks.
 */
const BRUSH_PREPARE_MS = 120;
/** Brushes on one axis this close merge when a gesture ends. */
const BRUSH_TOUCH_PIXELS = 1;
/** Where the plot keeps its brushes in the persistent state. */
const PSTATE_BRUSHES = "brushes";
/**
 * Brush range tags: pills centered on the axis, outside the brush at its top
 * and bottom edges, or just inside an edge that leaves no room outside (see
 * `placeBrushTags`).
 */
const BRUSH_TAG_HEIGHT = 18;
const BRUSH_TAG_PADDING = 6;
const BRUSH_TAG_GAP = 3;
const BRUSH_TAG_MAX_PIXELS = 120;
/** The tag font, as parallel.module.css sets it on .brushRange. */
const BRUSH_TAG_FONT_PIXELS = 11.5;
const BRUSH_TAG_FONT_WEIGHT = 600;

/**
 * Horizontal axes: their titles read along the axis, above its low end, after
 * the grip; flow badges go between them and the axis line, tick labels under it.
 */
const STACKED_TITLE_X = -25;
const STACKED_TITLE_START = 18;
const STACKED_TITLE_HIT_HEIGHT = 26;
const STACKED_TICK_BASELINE = 22;
/** The font of tick labels, as parallel.module.css sets it. */
const TICK_FONT_PIXELS = 11;
const TICK_FONT_WEIGHT = 400;
/** d3 drops tick labels by 0.32em, to center them on their tick. */
const TICK_FONT_DESCENT = 0.32 * TICK_FONT_PIXELS;
const STACKED_BADGE_X = -9;
/**
 * Brushes on a horizontal axis are slimmer, clear of its title and its tick
 * labels. The band that takes the pointer reaches from under the title to
 * under the tick labels.
 */
const STACKED_BRUSH_WIDTH = 24;
const STACKED_BAND_X = -12;
/** The smallest move of a brush edge along a horizontal axis that its tag tells. */
const STACKED_TAG_STEP_PIXELS = 3;
/** Space between two tick labels along a horizontal axis. */
const STACKED_LABEL_GAP = 8;
/** Category labels along a horizontal axis are not cut shorter than this. */
const STACKED_LABEL_MIN_PIXELS = 48;
/**
 * The square a finger takes a grip by, from the middle of the grip. It stops
 * short of the title of a horizontal axis, where a swipe scrolls, and of the
 * brush band of a vertical one.
 */
const GRIP_TOUCH_SIZE = 40;
const GRIP_TOUCH_REACH: Record<AxesDirection, { left: number; top: number }> = {
  horizontal: { left: -32, top: -20 },
  vertical: { left: -26, top: -31 },
};

/**
 * Horizontal layout. Tick labels sit `TICK_LABEL_OFFSET` left of their axis
 * and are cut to `TICK_LABEL_MAX_PIXELS`; neighboring axes stay at least
 * `AXIS_GAP` clear of the widest one, the plot scrolls sideways when they do
 * not fit, and the last axis keeps room for its whole title.
 */
const TICK_LABEL_OFFSET = 9;
/** The shortest a plot of horizontal axes is dragged to: about two of its axes. */
const MIN_STACKED_PLOT_PIXELS = 160;
/** Duration of the axis transitions after reordering, rescaling or inverting. */
const AXIS_TRANSITION_MS = 720;
const TICK_LABEL_MAX_PIXELS = 140;
const AXIS_GAP = 24;
const MIN_FIRST_AXIS_X = 40;
const LAST_TITLE_ROOM =
  TITLE_START_X + TITLE_MAX_PIXELS * Math.cos((TITLE_ANGLE_DEGREES * Math.PI) / 180) + 8;

/**
 * Cuts the first text node of `element` with an ellipsis until it is at most
 * `maxLength` pixels long, and returns the length it ends up with.
 */
function fitText(element: SVGTextElement, fullText: string, maxLength: number): number {
  // An empty text leaves no text node; a title child may follow the text.
  const first = element.firstChild;
  const textNode =
    first !== null && first.nodeType === Node.TEXT_NODE
      ? first
      : element.insertBefore(document.createTextNode(""), first);
  textNode.textContent = fullText;
  const fullLength = element.getComputedTextLength();
  if (fullLength <= maxLength) {
    return fullLength;
  }
  let low = 0;
  let high = fullText.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    textNode.textContent = `${fullText.slice(0, middle)}…`;
    if (element.getComputedTextLength() <= maxLength) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  textNode.textContent = `${fullText.slice(0, low)}…`;
  return element.getComputedTextLength();
}

/** The full text each brush tag element shows, fitted and measured when it changes. */
const brushTagTexts = new WeakMap<SVGGElement, string>();

/**
 * Like `fitText`, with a measuring function instead of the DOM: brush tags
 * change on every frame of a drag, and measuring SVG text forces a layout.
 */
export function fitWithMeasure(
  fullText: string,
  maxLength: number,
  measure: (text: string) => number,
): { text: string; width: number } {
  const fullWidth = measure(fullText);
  if (fullWidth <= maxLength) {
    return { text: fullText, width: fullWidth };
  }
  let low = 0;
  let high = fullText.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(`${fullText.slice(0, middle)}…`) <= maxLength) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const text = `${fullText.slice(0, low)}…`;
  return { text, width: measure(text) };
}

/**
 * The height of the browser's window. On a phone it is the screen's: the room
 * inside follows the address bar. In a notebook's frame, which is as tall as
 * the plots in it, only the whole window's says something.
 */
function windowHeight(touch: boolean): number {
  if (touch) {
    return window.screen.height;
  }
  return window.parent === window ? window.innerHeight : window.outerHeight;
}

/** Width of the tag reading `text`, cut to its longest. */
const tagWidth = (text: string, measure: (text: string) => number): number =>
  fitWithMeasure(text, BRUSH_TAG_MAX_PIXELS, measure).width + 2 * BRUSH_TAG_PADDING;

/**
 * Flow badges: on a categorical axis next to a brushed one, a pill right of
 * each category with an arrow pointing the way the selection flows and the
 * number of selected rows through the category.
 */
const FLOW_BADGE_HEIGHT = 16;
const FLOW_BADGE_PADDING = 5;
const FLOW_BADGE_OFFSET = 7;
const FLOW_ARROW_WIDTH = 8;
const FLOW_ARROW_GAP = 4;
/** Badges closer than this to the one above are left out, as are ones that would overlap. */
const FLOW_BADGE_MIN_GAP = FLOW_BADGE_HEIGHT + 2;
/** The badge font, as parallel.module.css sets it on .flowCount. */
const FLOW_FONT_PIXELS = 10.5;
const FLOW_FONT_WEIGHT = 600;

const badgeWidth = (text: string, measure: (text: string) => number): number =>
  2 * FLOW_BADGE_PADDING + FLOW_ARROW_WIDTH + FLOW_ARROW_GAP + measure(text);

interface FlowBadge {
  category: string;
  y: number;
  text: string;
  width: number;
  /** Where it starts, from the point of the axis it belongs to. */
  left: number;
  from: FlowAxis["from"];
}

/** A value tag at one end of a brush; `y` is the tag's vertical center. */
interface BrushTag {
  key: string;
  /** Id of the brush it labels. */
  brush: number;
  edge: "top" | "bottom";
  y: number;
  inside: boolean;
  text: string;
}

/** Widths of a drawn line, of a highlighted line and of the halo around it, in CSS pixels. */
const LINE_WIDTH = 1;
const HIGHLIGHT_WIDTH = 2.5;
const HALO_WIDTH = 7;
/** How far the pointer, or a fingertip, may be from a line to pick it. */
const HOVER_DISTANCE_PIXELS = 5;
const TAP_DISTANCE_PIXELS = 16;

/** Bin key of the deselected rows in the Canvas 2D fallback. */
const CONTEXT_BIN = -1;
/** How long after the last scroll event a scroll still counts as a gesture. */
const SCROLL_SETTLE_MS = 150;
const RENDER_QUALITY_LABELS: Record<RenderQuality, { label: string; title: string }> = {
  auto: {
    label: "Automatic",
    title: "Exact lines on a GPU; continuous density on software renderers with large data",
  },
  low: {
    label: "Continuous density",
    title:
      "Continuous all-row density with straight or eased curves; exact row highlights remain available",
  },
  full: {
    label: "Exact lines",
    title: "Draw individual rows; brushing redraws only what it changes",
  },
};
/** Peak opacity of the deselected-rows layer per theme. */
const CONTEXT_ALPHA_LIGHT = 0.28;
const CONTEXT_ALPHA_DARK = 0.34;

export type LineShape = "curved" | "straight";

const AXES_TITLES: Record<AxesDirection, string> = {
  vertical: "Vertical axes, side by side",
  horizontal: "Horizontal axes, stacked down the page",
};
/** The directions a user picks, drawn as the axes they make. */
const AXES_ICONS: Record<AxesDirection, React.ReactElement> = {
  vertical: (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 2.5v11M8 2.5v11M13 2.5v11"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  ),
  horizontal: (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.5 3h11M2.5 8h11M2.5 13h11"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  ),
};

/** The line shapes a user picks, drawn as the lines they make. */
const LINE_SHAPE_ICONS = {
  curved: (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.5 12.5C7 12.5 9 3.5 14.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  ),
  straight: (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M1.5 12.5 14.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  ),
} as const;
const isLineShape = (value: unknown): value is LineShape | "auto" =>
  value === "auto" || value === "curved" || value === "straight";

/** Target frame interval while lines draw progressively (60 Hz). */
const FRAME_BUDGET_MS = 16;
const INITIAL_MS_PER_LINE = 0.05;
const MIN_LINES_PER_FRAME = 100;
const MAX_LINES_PER_FRAME = 50_000;

/** Row counts in the toolbar. */
const COUNT_FORMAT = new Intl.NumberFormat("en-US");

export class ParallelPlot extends React.Component<ParallelPlotData, ParallelPlotState> {
  /** Margins in plot coordinates (see axesdirection.ts): top, right, bottom, left. */
  get m(): PlotMargins {
    return PLOT_MARGINS[this.direction];
  }
  /** The plot's frame on screen, without its scrollbar. */
  frame = { width: 0, height: 0 };
  private scrollbarHeight = 0;
  // Available space minus margins
  w = 0;
  h = 0;
  /** Device pixels per CSS pixel the canvases were last sized for. */
  pixelRatio = 1;

  pplot: PPlotInternal | null = null;

  dimensions_dom: d3.Selection<SVGGElement, string, SVGGElement, unknown> | null = null;
  /** Cached per-row pixels, colors and draw order of the filtered rows. */
  private lineGeometry: LineGeometry | null = null;
  /** The brushes' selection over the filtered rows, computed on the brush worker. */
  private masks: BrushSelection | null = null;
  /**
   * Incremented when a selection made elsewhere replaces the brushes' one,
   * or other rows are plotted: brush selections requested before then are
   * dropped when they arrive.
   */
  private selectionEpoch = 0;
  /** The rows every brushed axis but the focus passes, from the latest brush selection. */
  private brushPassing: { dimension: string; rows: Uint8Array } | null = null;
  /** Line renderer on the GPU; null when WebGL2 is unavailable and Canvas 2D draws. */
  webgl: WebGLLineRenderer | null = null;
  /** Continuous density on the page, where no render worker draws it. */
  continuous: ContinuousRenderer | null = null;
  /** The plot's renderer, which owns `workerCanvas`, wherever workers can draw on a canvas. */
  worker: RenderWorker | null = null;
  /** The render worker failed: the page draws from then on. */
  private workerFailed = false;
  continuousFrame = 0;
  continuousMetrics: ContinuousMetrics | null = null;
  /** The selection flags last computed, reused while the selection is unchanged. */
  private maskMemo: {
    geometry: LineGeometry;
    rows: ReadonlyArray<Datapoint>;
    mask: Uint8Array;
  } | null = null;
  /** The rows whose lines are drawn: the brush selection, or a selection made elsewhere. */
  private drawnSelection: ReadonlyArray<Datapoint> | null = null;
  /** Live brushes stay columnar until publication; row identity rejects masks from old datasets. */
  private liveBrushMask: {
    rows: ReadonlyArray<Datapoint>;
    mask: Uint8Array;
    count: number;
    /** The version the render worker holds this selection as, for frames to name. */
    version: BrushVersion | null;
  } | null = null;
  /** The brush selection and render worker linked by a channel (see BrushSelection.attachRender). */
  private linkedSelection: { masks: BrushSelection; worker: RenderWorker; link: number } | null =
    null;
  private links = 0;
  /** The last selection this plot handed to HiPlot. */
  private publishedSelection: ReadonlyArray<Datapoint> | null = null;
  /** Incremented by every draw, so a progressive draw stops once superseded. */
  private drawGeneration = 0;
  /** The pending animation frame of a progressive draw, if one is in flight. */
  drawingFrame: number | null = null;
  /** Smoothed cost of one line, from measured frame intervals (see `paths`). */
  msPerLine = INITIAL_MS_PER_LINE;

  xscale: d3.ScalePoint<string> = d3.scalePoint<string>();

  /** Widest tick label drawn, which sets the minimum spacing between axes. */
  tickLabelWidth = 40;

  // Rendering
  root_ref = React.createRef<HTMLDivElement>();
  resizable_ref = React.createRef<ResizableH>();
  /**
   * The plot scrolls virtually: it stays at the frame's size and draws the
   * part of the axes in view, shifted by `scrollLeft`, so only what is on
   * screen is painted and drawn. It sticks inside a scroller, over a spacer
   * as long as all the axes: the scroller's offset is the axes' offset, so
   * swipes over the plot, its scrollbar and the wheel all scroll the axes.
   */
  plot_ref = React.createRef<HTMLDivElement>();
  scroller_ref = React.createRef<HTMLDivElement>();
  spacer_ref = React.createRef<HTMLDivElement>();
  scrollLeft = 0;
  autoscroll: HorizontalAutoscroll | null = null;
  /** How axes face by default: high colors at the top (see orientation.ts). */
  orientation: ColorOrientation = NO_ORIENTATION;
  /** Width of all the axes, in plot coordinates. */
  contentW = 0;
  foreground_ref = React.createRef<HTMLCanvasElement>();
  /**
   * The render worker's canvas, made for each mount: the worker takes its
   * control for good, which a remounted element could not give again.
   */
  workerCanvas: HTMLCanvasElement | null = null;
  foreground: CanvasRenderingContext2D | null = null;
  highlighted_ref = React.createRef<HTMLCanvasElement>();
  highlighted: CanvasRenderingContext2D | null = null;

  svg_ref = React.createRef<SVGSVGElement>();
  svgg_ref = React.createRef<SVGGElement>();

  // Dimensions, scaling and axis
  yscale: { [dimension: string]: ParamScale } = {};

  /**
   * The brushes of each brushed axis. An axis without brushes has no entry;
   * a row passes an axis when it is in any of its brushes.
   */
  private brushes = new Map<string, AxisBrush[]>();
  private nextBrushId = 0;
  private brushGesture: BrushGesture | null = null;
  /** Draws, moves, resizes and removes brushes on the axis it is called on. */
  private brushDrag = d3
    .drag<SVGGElement, string, d3.SubjectPosition>()
    // Fingers have gestures of their own (see axistouch.ts).
    .touchable(() => false)
    .subject((event: d3.D3DragEvent<SVGGElement, string, d3.SubjectPosition>) => ({
      x: event.x,
      y: event.y,
    }))
    .on("start", (event: d3.D3DragEvent<SVGGElement, string, d3.SubjectPosition>, dimension) =>
      this.startBrushGesture(event, dimension),
    )
    .on("drag", (event: d3.D3DragEvent<SVGGElement, string, d3.SubjectPosition>) =>
      this.continueBrushGesture(event.y),
    )
    .on("end", () => this.endBrushGesture());

  /** Which way the axes run now. */
  get direction(): AxesDirection {
    return axesDirection(this.state.axes, this.state.narrow);
  }

  private get horizontal(): boolean {
    return this.direction === "horizontal";
  }

  /** A plot coordinate's place on screen, in pixels from the frame's corner. */
  private onScreen({ x, y }: LinePoint): { left: number; top: number } {
    const across = x + this.m[3] - this.scrollLeft;
    const along = y + this.m[0];
    return this.horizontal
      ? { left: this.frame.width - along, top: across }
      : { left: across, top: along };
  }

  /** The heights the user gave the plot, which a remounted one keeps. */
  private get givenHeights(): Partial<Record<AxesDirection, number>> {
    this.props.window_state.heights ??= {};
    return this.props.window_state.heights;
  }

  /** The height of a plot of `count` axes: the one it was dragged to, or one that suits them. */
  private heightFor(direction: AxesDirection, count: number, width: number): number {
    const given = this.givenHeights[direction];
    if (given !== undefined) {
      return given;
    }
    const touch = matchesMedia(COARSE_POINTER);
    const screenHeight = heldScreenHeight(window.screen, windowHeight(touch), width);
    return direction === "horizontal"
      ? stackedHeight(count, screenHeight)
      : uprightHeight(screenHeight, touch);
  }

  /** The brushes of one axis as drawn, from the top. */
  brushSpans(dimension: string): DrawnBrush[] {
    const brushes = this.brushes.get(dimension);
    const scale = this.yscale[dimension];
    if (brushes === undefined || scale === undefined) {
      return [];
    }
    return brushes
      .map((brush) => ({ id: brush.id, ...intervalPixels(scale.range(), brush) }))
      .sort((a, b) => a.top - b.top);
  }

  /** The displayed axes with at least one brush, in axis order. */
  private brushedDimensions(): string[] {
    return this.state.dimensions.filter((dimension) => this.brushes.has(dimension));
  }

  /** Whether the axis of `dimension` holds a brush. */
  hasBrushes(dimension: string): boolean {
    return this.brushes.has(dimension);
  }

  private highlightContext(): CanvasRenderingContext2D {
    if (this.highlighted === null) {
      throw new Error("The parallel plot is not initialized yet");
    }
    return this.highlighted;
  }

  /**
   * Horizontal position of a displayed dimension's axis, on a device pixel:
   * its line, ticks and labels are then drawn sharp.
   */
  xPosition(dimension: string): number {
    const x = this.xscale(dimension);
    if (x === undefined) {
      throw new Error(`Dimension ${dimension} is not displayed`);
    }
    return Math.round(x * this.pixelRatio) / this.pixelRatio;
  }

  /** Flips an axis; its brushes keep their values, as they are kept along the scale. */
  toggleInvertAxis(d: string): void {
    const labels = d3
      .select(mounted(this.root_ref))
      .selectAll<SVGTextElement, string>(`.${pstyle.pplotLabel}`)
      .filter((p) => p === d);

    const willBeInverted = !this.isInverted(d);
    this.setState((prevState) => {
      const invert = new Set(prevState.invert);
      const upright = new Set(prevState.upright);
      if (willBeInverted) {
        invert.add(d);
        upright.delete(d);
      } else {
        invert.delete(d);
        upright.add(d);
      }
      return { invert, upright };
    });
    this.setScaleRange(d, willBeInverted);
    if (willBeInverted) {
      labels.style("text-decoration", "underline");
    } else {
      labels.style("text-decoration", null);
    }
  }

  constructor(props: ParallelPlotData) {
    super(props);
    this.state = {
      // Both follow the element once it is mounted.
      height: UPRIGHT_HEIGHT,
      width: 0,
      narrow: false,
      order: readState(props.persistentState, "order", isStringArray, props.order ?? []),
      hide: new Set(
        readState(
          props.persistentState,
          "hide",
          isStringArray,
          defaultHiddenColumns(props.hide ?? [], props.order ?? []),
        ),
      ),
      invert: new Set(
        readState(props.persistentState, "invert", isStringArray, props.invert ?? []),
      ),
      upright: new Set(readState(props.persistentState, "upright", isStringArray, [])),
      dimensions: [],
      axes: readState(props.persistentState, "axes", isAxesChoice, "auto"),
      lineShape:
        readState(props.persistentState, "lineShape", isLineShape, "curved") === "straight"
          ? "straight"
          : "curved",
      renderQuality: readState(props.persistentState, "renderQuality", isRenderQuality, "auto"),
      slowFrames: false,
      brushed: false,
      hover: null,
      dragging: null,
    };
  }
  static defaultProps = {
    categoricalMaximumValues: 200,
  };
  componentWillUnmount() {
    this.root_ref.current?.removeEventListener("wheel", this.onWheel);
    this.root_ref.current?.removeEventListener("contextmenu", preventNativeMenu);
    this.autoscroll?.dispose();
    this.autoscroll = null;
    d3.select(this.svgg_ref.current).selectAll("*").remove();
    this.cancelDrawing();
    this.continuous?.dispose();
    this.continuous = null;
    this.worker?.dispose();
    this.worker = null;
    this.workerCanvas?.remove();
    this.workerCanvas = null;
    this.masks?.dispose();
    this.masks = null;
    this.webgl?.dispose();
    this.webgl = null;
    this.props.context_menu_ref?.current?.removeCallbacks(this);
    this.cancelBrushMove();
    this.cancelBrushPreparation();
    this.sendBrushExtents.cancel();
    this.fitTickLabelsAfterTransition.cancel();
    this.on_resize.cancel();
    if (this.scrollFrame !== null) {
      cancelAnimationFrame(this.scrollFrame);
    }
    if (this.scrollSettle !== null) {
      clearTimeout(this.scrollSettle);
    }
    if (this.frameWatch !== null) {
      cancelAnimationFrame(this.frameWatch);
    }
  }
  componentDidUpdate(prevProps: ParallelPlotData, prevState: ParallelPlotState) {
    // A selection made elsewhere (table search, Keep/Exclude, a lasso) or a
    // change of the plotted rows replaces the drawn selection, whose rows may
    // not be plotted anymore. This comes first: everything below draws the
    // selection, and a brush selection requested below must carry the new
    // epoch to be shown. Our own brush selections are drawn when published.
    const selectionChanged =
      prevProps.rows_selected !== this.props.rows_selected &&
      this.props.rows_selected !== this.publishedSelection;
    if (selectionChanged || prevProps.rows_filtered !== this.props.rows_filtered) {
      this.selectionEpoch += 1;
      this.liveBrushMask = null;
      this.maskMemo = null;
      this.drawnSelection = this.props.rows_selected;
    }
    const turned =
      this.pplot !== null && axesDirection(prevState.axes, prevState.narrow) !== this.direction;
    if (
      !turned &&
      (prevState.height !== this.state.height || prevState.width !== this.state.width)
    ) {
      this.on_resize();
    }
    // Scales first: laying the axes out reads the scale of every dimension,
    // including the ones just shown.
    if (
      this.pplot &&
      (this.state.dimensions !== prevState.dimensions ||
        prevProps.params_def !== this.props.params_def)
    ) {
      if (prevProps.params_def !== this.props.params_def) {
        this.orientation = this.colorOrientation();
      }
      const drop_scales: string[] = [];
      this.state.dimensions.forEach((d: string) => {
        if (prevProps.params_def === this.props.params_def && prevState.dimensions.includes(d)) {
          return;
        }
        const new_scale = this.createScale(d);
        if (new_scale === null) {
          drop_scales.push(d);
          return;
        }
        this.yscale[d] = new_scale;
      });
      drop_scales.forEach((d: string) => {
        this.remove_axis(d);
      });
    }
    if (prevState.dimensions !== this.state.dimensions && this.dimensions_dom !== null) {
      if (
        this.brushGesture !== null &&
        !this.state.dimensions.includes(this.brushGesture.dimension)
      ) {
        this.callOffTouch();
      }
      this.dimensions_dom.filter((p) => this.state.dimensions.indexOf(p) === -1).remove();
      this.dimensions_dom = this.dimensions_dom.filter(
        (p) => this.state.dimensions.indexOf(p) !== -1,
      );
      if (prevState.dimensions.length !== this.state.dimensions.length) {
        // Spacing and plot width follow the number of axes.
        this.compute_dimensions();
      }
      this.xscale.domain(this.state.dimensions);
      const g = d3.select(this.svgg_ref.current).selectAll<SVGGElement, string>(".dimension");
      const translate = (p: string) => `translate(${this.position(p)})`;
      if (this.state.dragging) {
        g.attr("transform", translate);
      } else {
        g.transition().attr("transform", translate);
      }

      this.update_ticks();
      this.updateAxisTitlesAnglesAndFontSize();
      // A hidden axis no longer filters: its brushes go, and the selection follows.
      const hiddenBrushed = Array.from(this.brushes.keys()).filter(
        (dimension) => !this.state.dimensions.includes(dimension),
      );
      if (hiddenBrushed.length > 0) {
        for (const dimension of hiddenBrushed) {
          this.brushes.delete(dimension);
        }
        this.commitBrushes();
      } else {
        // Which axes neighbor a brush changed with the order.
        this.drawFlowBadgesAgain();
      }
    }
    // Highlight polylines
    if (
      this.highlighted !== null &&
      (prevProps.rows_highlighted !== this.props.rows_highlighted ||
        prevProps.rows_filtered !== this.props.rows_filtered ||
        prevProps.dark !== this.props.dark ||
        prevProps.color_binning !== this.props.color_binning ||
        prevState.lineShape !== this.state.lineShape ||
        prevState.renderQuality !== this.state.renderQuality ||
        prevState.slowFrames !== this.state.slowFrames)
    ) {
      const highlighted = this.highlighted;
      highlighted.clearRect(0, 0, this.w, this.h);
      if (this.props.rows_highlighted.length === 0) {
        this.lineCanvases().style("opacity", null);
      } else {
        this.lineCanvases().style("opacity", "0.45");
        const halo = getComputedStyle(mounted(this.root_ref)).getPropertyValue("--hip-halo");
        highlighted.lineJoin = "round";
        highlighted.lineCap = "round";
        this.props.rows_highlighted.forEach((dp: Datapoint) => {
          // A halo in the background color lifts the line off the density beneath it.
          highlighted.lineWidth = HALO_WIDTH;
          this.path(dp, highlighted, halo);
          highlighted.lineWidth = HIGHLIGHT_WIDTH;
          this.path(dp, highlighted, this.props.get_color_for_row(dp, 1));
        });
      }
    }
    // Dimension added - redraw missing axis
    const oldDimsSet = new Set(prevState.dimensions);
    if (
      this.pplot &&
      !turned &&
      !this.state.dimensions.every((value) => oldDimsSet.has(value)) &&
      this.pplot.redraw_axis()
    ) {
      this.redrawLines();
    }
    if (
      this.pplot &&
      prevProps.colorby !== this.props.colorby &&
      prevProps.params_def === this.props.params_def
    ) {
      this.reorient();
    }
    // Rescale to new dataset domain
    if (this.pplot && prevProps.params_def !== this.props.params_def) {
      this.brush_clear_all();
      this.underlineInvertedTitles();
      this.update_ticks();
      this.cancelDrawing();
    }
    if (
      selectionChanged &&
      isLassoSelection(this.props.rows_selected_filter) &&
      this.brushes.size > 0
    ) {
      this.dropBrushesReplacedByLasso();
    }
    if (turned) {
      this.turnAxes();
    } else if (
      selectionChanged ||
      prevProps.color_binning !== this.props.color_binning ||
      prevProps.color_mode !== this.props.color_mode ||
      prevProps.dark !== this.props.dark ||
      prevState.lineShape !== this.state.lineShape ||
      prevState.renderQuality !== this.state.renderQuality ||
      prevState.slowFrames !== this.state.slowFrames ||
      prevProps.colorby !== this.props.colorby ||
      prevState.height !== this.state.height ||
      prevState.width !== this.state.width
    ) {
      this.redrawLines();
    }
    // Saved last, once the change applied: a display rebuilt after an error
    // starts from the last state that worked.
    if (prevState.invert !== this.state.invert) {
      this.props.persistentState.set("invert", Array.from(this.state.invert));
    }
    if (prevState.upright !== this.state.upright) {
      this.props.persistentState.set("upright", Array.from(this.state.upright));
    }
    if (prevState.hide !== this.state.hide) {
      this.props.persistentState.set("hide", Array.from(this.state.hide));
    }
    if (prevState.renderQuality !== this.state.renderQuality) {
      this.props.persistentState.set("renderQuality", this.state.renderQuality);
    }
    if (prevState.lineShape !== this.state.lineShape) {
      this.props.persistentState.set("lineShape", this.state.lineShape);
    }
    if (prevState.axes !== this.state.axes) {
      this.props.persistentState.set("axes", this.state.axes);
    }
    if (prevState.order !== this.state.order) {
      this.props.persistentState.set("order", this.state.order);
    }
  }
  /**
   * Lays the plot out and draws it for the other direction of its axes. The
   * state has that direction's height already (see `heightFor`). Brushes are
   * positions along the axes, so they stay.
   */
  private turnAxes(): void {
    this.callOffTouch();
    mounted(this.resizable_ref).setHeight(this.state.height);
    const scroller = mounted(this.scroller_ref);
    scroller.scrollLeft = 0;
    scroller.scrollTop = 0;
    this.clearHover();
    this.on_resize.cancel();
    this.compute_dimensions();
    this.pplot?.redraw_axis();
    this.redrawLines();
    this.props.sendMessage("height_changed", () => null);
  }

  /** Lays the plot out again for its size, and draws it. */
  private relayout = (): void => {
    this.layOut();
    this.drawFlowBadgesAgain();
    this.redrawLines();
    this.props.sendMessage("height_changed", () => null);
  };
  /** Once resizing settles. */
  private on_resize = _.debounce(this.relayout, 100);

  /** Places everything but the lines for the plot's size and its widest tick label. */
  private layOut(): void {
    this.compute_dimensions();
    this.dimensions_dom
      ?.attr("transform", (d) => `translate(${this.xPosition(d)})`)
      .each((dimension, index, nodes) => {
        d3.select(nodes[index])
          .select<SVGGElement>(`.${pstyle.axis}`)
          .call(this.get_axis(dimension));
      });
    this.updateAxisTitlesAnglesAndFontSize();
    this.fitTickLabels();
    this.drawBrushes();
  }
  /** Whether a brush or an axis is being dragged (see `draftFrame`). */
  private interacting = false;

  private startBrushGesture(
    event: d3.D3DragEvent<SVGGElement, string, d3.SubjectPosition>,
    dimension: string,
  ): void {
    const target = event.sourceEvent.target;
    if (!(target instanceof Element)) {
      throw new Error("A brush gesture started outside the brush band");
    }
    const band = target.closest("[data-brush-id]");
    if (band === null) {
      this.beginBrush(dimension, event.y, null, false);
      return;
    }
    const edge = target.getAttribute("data-edge");
    this.beginBrush(
      dimension,
      event.y,
      {
        id: Number(band.getAttribute("data-brush-id")),
        part: edge === "top" || edge === "bottom" ? edge : "move",
      },
      false,
    );
  }

  /**
   * A press at `y` on an axis's brush band: on a brush edge it resizes the
   * brush, on a brush it moves it, elsewhere (`pressed` null) it draws a new
   * brush. Nothing changes until the pointer moves past the click tolerance;
   * a finger already has, so its gestures never end as clicks.
   */
  private beginBrush(
    dimension: string,
    y: number,
    pressed: BrushPart | null,
    touch: boolean,
  ): void {
    this.interacting = true;
    this.letGoOfBrush();
    this.focusDimension = dimension;
    this.cancelBrushPreparation();
    this.clearHover();
    this.props.context_menu_ref?.current?.hide();
    const gesture = {
      dimension,
      origin: y,
      before: this.brushes.get(dimension) ?? [],
      moved: touch,
      touch,
    };
    if (pressed === null) {
      this.brushGesture = {
        ...gesture,
        kind: "create",
        brushId: this.nextBrushId++,
        initial: null,
      };
      return;
    }
    const initial = this.brushSpans(dimension).find((span) => span.id === pressed.id);
    if (initial === undefined) {
      throw new Error(`Brush ${pressed.id} is not on axis ${dimension}`);
    }
    this.brushGesture = { ...gesture, kind: pressed.part, brushId: pressed.id, initial };
    this.drawBrushes(dimension);
  }

  /** The gestures of one finger on the brush band of an axis. */
  private listenBrushTouches(band: SVGGElement, dimension: string): void {
    listenAxisTouches(band, {
      direction: () => this.direction,
      position: (touch) => d3.pointer(touch, mounted(this.svgg_ref))[1],
      start: (y) =>
        this.beginBrush(
          dimension,
          y,
          brushPartAt(this.brushSpans(dimension), y, TOUCH_EDGE_REACH),
          true,
        ),
      move: (y) => this.continueBrushGesture(y),
      end: () => this.endBrushGesture(),
      cancel: () => this.cancelBrushGesture(),
      tap: (y) => this.tapAxis(dimension, y),
    });
  }

  /**
   * A tap on an axis picks the brush under it, which then shows its tags over
   * the others' and a cross; a tap on the cross removes the brush, and one
   * beside the brushes lets go. A finger misses too often for a tap to remove
   * a brush at once, as a click does.
   */
  private tapAxis(dimension: string, y: number): void {
    const spans = this.brushSpans(dimension);
    const tapped = brushPartAt(spans, y, TAP_REACH);
    if (tapped === null) {
      this.letGoOfBrush();
      return;
    }
    const span = spans.find(({ id }) => id === tapped.id);
    const onCross =
      span !== undefined && Math.abs(y - (span.top + span.bottom) / 2) <= REMOVE_TAP_REACH;
    const picked = this.pickedBrush;
    if (onCross && picked?.dimension === dimension && picked.id === tapped.id) {
      this.pickedBrush = null;
      this.setAxisBrushes(
        dimension,
        brushesAfterClick(this.brushes.get(dimension) ?? [], tapped.id),
      );
      this.commitBrushes();
      return;
    }
    this.pickedBrush = { dimension, id: tapped.id };
    this.drawBrushes();
  }

  /** Lets go of the brush a tap picked, if any. */
  private letGoOfBrush(): void {
    if (this.pickedBrush !== null) {
      this.pickedBrush = null;
      this.drawBrushes();
    }
  }

  /** Takes back a brush gesture the browser called off: the axis is as it was before. */
  private cancelBrushGesture(): void {
    const gesture = this.brushGesture;
    if (gesture === null) {
      throw new Error("A brush gesture was called off before it started");
    }
    this.brushGesture = null;
    this.interacting = false;
    this.cancelBrushMove();
    this.setAxisBrushes(gesture.dimension, gesture.before);
    this.commitBrushes();
  }

  /** Takes back the brush under a finger whose brush band goes away: it hears no more of it. */
  private callOffTouch(): void {
    if (this.brushGesture?.touch === true) {
      this.cancelBrushGesture();
    }
  }

  /** Follows the pointer at `y` (axis pixels), coalescing moves while rendering is busy. */
  private continueBrushGesture(y: number): void {
    const gesture = this.brushGesture;
    if (gesture === null) {
      throw new Error("A brush gesture moved before it started");
    }
    if (!gesture.moved && Math.abs(y - gesture.origin) < BRUSH_CLICK_PIXELS) {
      return;
    }
    gesture.moved = true;
    const pointer = Math.max(0, Math.min(this.h, y));
    const { initial } = gesture;
    let span: PixelSpan;
    if (initial === null) {
      const start = Math.max(0, Math.min(this.h, gesture.origin));
      span = { top: Math.min(start, pointer), bottom: Math.max(start, pointer) };
    } else if (gesture.kind === "move") {
      const height = initial.bottom - initial.top;
      const top = Math.max(0, Math.min(this.h - height, initial.top + y - gesture.origin));
      span = { top, bottom: top + height };
    } else {
      // The edge moves as far as the pointer, which may have taken it from beside it; the
      // opposite edge stays, and dragging past it turns the brush over, as d3's brushes do.
      const [taken, anchor] =
        gesture.kind === "top" ? [initial.top, initial.bottom] : [initial.bottom, initial.top];
      const edge = Math.max(0, Math.min(this.h, taken + y - gesture.origin));
      span = { top: Math.min(anchor, edge), bottom: Math.max(anchor, edge) };
    }
    const interval = pixelInterval(this.yscale[gesture.dimension].range(), span);
    const others = (this.brushes.get(gesture.dimension) ?? []).filter(
      (brush) => brush.id !== gesture.brushId,
    );
    this.brushes.set(gesture.dimension, [...others, { id: gesture.brushId, ...interval }]);
    this.drawBrushes(gesture.dimension);
    this.scheduleBrushFrame();
  }

  /**
   * Ends a brush gesture: a click on a brush removes it, a click elsewhere
   * on the axis removes all its brushes; after a drag, empty brushes go and
   * the brushes of the axis that overlap or touch merge.
   */
  private endBrushGesture(): void {
    const gesture = this.brushGesture;
    if (gesture === null) {
      throw new Error("A brush gesture ended before it started");
    }
    this.brushGesture = null;
    this.interacting = false;
    this.cancelBrushMove();
    const brushes = this.brushes.get(gesture.dimension) ?? [];
    if (!gesture.moved) {
      if (brushes.length === 0) {
        return;
      }
      const clicked = gesture.kind === "create" ? null : gesture.brushId;
      this.setAxisBrushes(gesture.dimension, brushesAfterClick(brushes, clicked));
      this.commitBrushes();
      return;
    }
    this.setAxisBrushes(
      gesture.dimension,
      brushes.filter((brush) => brush.end > brush.start),
    );
    if (gesture.touch) {
      // The finger is gone but its brush stays picked: its tags and its cross show.
      const drawn = brushes.find((brush) => brush.id === gesture.brushId);
      const kept = (this.brushes.get(gesture.dimension) ?? []).find(
        (brush) => drawn !== undefined && brush.start <= drawn.start && drawn.end <= brush.end,
      );
      this.pickedBrush = kept === undefined ? null : { dimension: gesture.dimension, id: kept.id };
    }
    this.commitBrushes();
  }

  /**
   * Replaces the brushes of an axis, merging those that overlap or touch and
   * dropping one that covers the whole axis, which filters nothing; the axis
   * is unbrushed when none is left.
   */
  private setAxisBrushes(dimension: string, brushes: ReadonlyArray<AxisBrush>): void {
    const touching = BRUSH_TOUCH_PIXELS / Math.max(1, this.h);
    const kept = mergeBrushes(brushes, touching).filter((brush) => !coversWholeAxis(brush));
    if (kept.length === 0) {
      this.brushes.delete(dimension);
      return;
    }
    this.brushes.set(dimension, kept);
  }

  /**
   * Sets the brushes of one axis from pixel spans, `[top, bottom]` from the
   * axis top, as if drawn by hand, and publishes the selection.
   */
  setBrushes(dimension: string, spans: ReadonlyArray<readonly [number, number]>): void {
    const range = this.yscale[dimension].range();
    this.setAxisBrushes(
      dimension,
      spans.map(([top, bottom]) => ({
        id: this.nextBrushId++,
        ...pixelInterval(range, { top, bottom }),
      })),
    );
    this.commitBrushes();
  }

  /**
   * A lasso replaces the selection, brushes included: they go, without
   * publishing the selection they made, and the next brush replaces the
   * lasso's selection in turn.
   */
  private dropBrushesReplacedByLasso(): void {
    this.brushes.clear();
    this.props.persistentState.set(PSTATE_BRUSHES, {});
    this.sendBrushExtents();
    this.drawBrushes();
    this.markBrushedTitles([]);
    this.updateFlowBadges(new Set(), this.selectionMask(this.geometry()));
    this.setState({ brushed: false });
  }

  /** Titles of brushed axes are bold. */
  private markBrushedTitles(brushed: ReadonlyArray<string>): void {
    d3.select(mounted(this.root_ref))
      .selectAll<SVGTextElement, string>(`.${pstyle.pplotLabel}`)
      .style("font-weight", (dimension) => (brushed.includes(dimension) ? "bold" : null));
  }

  /** Clears the brushes of one axis. */
  clearAxisBrushes(dimension: string): void {
    this.brushes.delete(dimension);
    this.commitBrushes();
  }

  /** Saves the brushes, tells Python about them and publishes the selection they make. */
  private commitBrushes(): void {
    const saved: SavedBrushes = {};
    this.brushes.forEach((brushes, dimension) => {
      const scale = this.yscale[dimension];
      saved[dimension] = brushes.map((brush) => savedBrushFor(scale, brush));
    });
    this.props.persistentState.set(PSTATE_BRUSHES, saved);
    this.sendBrushExtents();
    void this.pplot?.brush(true);
  }

  /**
   * Reads the brushes saved for the displayed axes, projecting the values
   * each one selected onto the axis as it is now.
   */
  private restoreBrushes(): void {
    const saved = readState(this.props.persistentState, PSTATE_BRUSHES, isSavedBrushes, {});
    Object.entries(saved).forEach(([dimension, brushes]) => {
      const scale = this.yscale[dimension];
      if (!this.state.dimensions.includes(dimension) || scale === undefined) {
        return;
      }
      const intervals = brushes.flatMap((brush) =>
        isSavedPositions(brush)
          ? [{ start: brush[0], end: brush[1] }]
          : savedBrushIntervals(scale, brush),
      );
      this.setAxisBrushes(
        dimension,
        intervals.map((interval) => ({ id: this.nextBrushId++, ...interval })),
      );
    });
  }

  /** The brush under the mouse, highlighted with its tags while no gesture runs. */
  private hoveredBrush: { dimension: string; id: number } | null = null;
  /** The brush a finger picked, highlighted with a cross until it lets go or a mouse takes over. */
  private pickedBrush: { dimension: string; id: number } | null = null;

  /**
   * The brush of an axis being interacted with: the one a gesture draws,
   * moves or resizes, else the one under the pointer, else the one a finger
   * picked.
   */
  private activeBrush(dimension: string): number | null {
    const gesture = this.brushGesture;
    if (gesture !== null) {
      return gesture.dimension === dimension ? gesture.brushId : null;
    }
    const active = this.hoveredBrush ?? this.pickedBrush;
    if (active === null || active.dimension !== dimension) {
      return null;
    }
    // It may have gone since, with "Reset brushes" or a lasso.
    const exists = (this.brushes.get(dimension) ?? []).some((brush) => brush.id === active.id);
    return exists ? active.id : null;
  }

  private hoverBrush(dimension: string, id: number, entered: boolean): void {
    const hovered = this.hoveredBrush;
    if (entered) {
      this.letGoOfBrush();
      this.hoveredBrush = { dimension, id };
    } else if (hovered !== null && hovered.dimension === dimension && hovered.id === id) {
      this.hoveredBrush = null;
    } else {
      return;
    }
    if (this.brushGesture === null) {
      this.drawBrushes(dimension);
    }
  }

  /**
   * A brush move selects rows and posts a frame at most once per display
   * frame: the first move of a frame at once, the latest of the others when
   * the next frame starts. On the render worker nothing waits for the
   * renderer, which draws the newest selection it holds; lines the page
   * draws wait for its renderer to finish a frame instead, so frames do not
   * queue behind the pointer, though a new gesture interrupts refinement.
   */
  private brushMoveFrame: number | null = null;
  /** A move arrived since the last selection, which the next display frame selects. */
  private brushMovePending = false;
  private scheduleBrushFrame(): void {
    this.brushMovePending = true;
    if (this.brushMoveFrame !== null) return;
    this.runBrushMove();
  }

  private runBrushMove = (): void => {
    this.brushMoveFrame = null;
    if (!this.brushMovePending) return;
    if (!this.brushMoveBlocked()) {
      this.brushMovePending = false;
      void this.pplot?.brush(false);
    }
    this.brushMoveFrame = requestAnimationFrame(this.runBrushMove);
  };

  /** Whether a brush move waits for the page's renderer to finish its frame. */
  private brushMoveBlocked(): boolean {
    if (this.linesOnWorker()) return false;
    return (
      Boolean(this.webgl?.busy) ||
      Boolean(this.continuous?.busy && !(this.interacting && this.continuous.refining))
    );
  }

  cancelBrushMove(): void {
    this.brushMovePending = false;
    if (this.brushMoveFrame !== null) {
      cancelAnimationFrame(this.brushMoveFrame);
      this.brushMoveFrame = null;
    }
  }
  /** The plot's frame was dragged to another height, or its column changed width. */
  onResize = (height: number, width: number): void => {
    if (this.state.height === height && this.state.width === width) {
      return;
    }
    if (this.state.height !== height) {
      this.givenHeights[this.direction] = height;
    }
    const narrow = isNarrowPlot(width, this.state.narrow);
    const direction = axesDirection(this.state.axes, narrow);
    this.setState({
      width,
      narrow,
      height:
        direction === this.direction
          ? height
          : this.heightFor(direction, this.state.dimensions.length, width),
    });
  };

  get_axis(d: string): d3.Axis<AxisValue> {
    return columnAxis(this.yscale[d], this.h, this.axisStyleOf(d));
  }

  /** How an axis writes numbers, decided from every row of its column. */
  private axisStyleOf(dimension: string): AxisStyle {
    return columnAxisStyle(
      this.props.params_def_unfiltered[dimension],
      this.yscale[dimension].paramType,
      tickCountFor(this.h),
    );
  }

  render() {
    const shapes: { shape: LineShape; label: string; title: string; icon?: React.ReactElement }[] =
      [
        {
          shape: "curved",
          label: "Curved",
          title: "Curved: smooth monotone splines through the axes",
          icon: LINE_SHAPE_ICONS.curved,
        },
        {
          shape: "straight",
          label: "Straight",
          title: "Straight: straight segments between axes",
          icon: LINE_SHAPE_ICONS.straight,
        },
      ];
    const lineShapes = (
      <fieldset className={controls.segmented} aria-label="Line shape">
        {shapes.map(({ shape, label, title, icon }) => (
          <button
            key={shape}
            type="button"
            title={
              this.continuousMode() && shape === "curved"
                ? "Curved: pair-local eased density; exact highlights retain the original spline"
                : title
            }
            aria-label={label}
            aria-pressed={this.state.lineShape === shape}
            className={icon === undefined ? undefined : controls.iconSegment}
            onClick={() => this.setState({ lineShape: shape })}
          >
            {icon ?? label}
          </button>
        ))}
      </fieldset>
    );
    const columns = (
      <ColumnPicker
        columns={this.pickableColumns()}
        shown={new Set(this.state.dimensions)}
        onShow={(names) => this.setColumnsShown(names, true)}
        onHide={(names) => this.setColumnsShown(names, false)}
      />
    );
    const reset = (
      <button
        type="button"
        className={controls.button}
        disabled={!this.state.brushed}
        title="Clear every brush and select all rows"
        onClick={() => this.brush_clear_all()}
      >
        Reset brushes
      </button>
    );
    const { narrow } = this.state;
    const touch = matchesMedia(COARSE_POINTER);
    const toolbar = narrow ? (
      // Over the plot rather than in the header: in reach, and whole on a phone.
      <div className={`${pstyle.toolbar} ${pstyle.toolbarInline}`} data-testid="plot-toolbar">
        {columns}
        {reset}
        <Popover
          trigger={
            <>
              View
              {CHEVRON}
            </>
          }
          label="How the plot is drawn"
          title="Axes direction, line shape and drawing quality"
          align="end"
          testId="plot-view-button"
        >
          {(close) => (
            <>
              <div className={pstyle.viewRow}>
                <span>Axes</span>
                {this.renderAxesControl(close)}
              </div>
              <div className={pstyle.viewRow}>
                <span>Lines</span>
                {lineShapes}
              </div>
              {this.renderQualityChoices(close)}
            </>
          )}
        </Popover>
      </div>
    ) : (
      <div className={pstyle.toolbar}>
        {(touch || this.horizontal) && this.renderAxesControl()}
        {lineShapes}
        {this.renderQualityControl()}
        {columns}
        {reset}
      </div>
    );
    const slot = this.props.header_toolbar;
    return (
      <>
        {slot === undefined || narrow ? toolbar : slot !== null && createPortal(toolbar, slot)}
        <ResizableH
          ref={this.resizable_ref}
          initialHeight={this.state.height}
          minHeight={
            this.horizontal
              ? MIN_STACKED_PLOT_PIXELS
              : this.m[0] + this.m[2] + 100 + this.scrollbarHeight
          }
          onResize={this.onResize}
        >
          <div
            ref={this.root_ref}
            className={`${pstyle["parallel-plot-chart"]} pplot-root`}
            style={{ height: this.state.height }}
          >
            <div
              ref={this.scroller_ref}
              className={pstyle.scroller}
              onScroll={this.onScroll}
              data-testid="pplot-scroller"
            >
              <div ref={this.spacer_ref}>
                <div ref={this.plot_ref} className={pstyle.plot}>
                  <canvas ref={this.foreground_ref}></canvas>
                  <canvas ref={this.highlighted_ref}></canvas>
                  <svg
                    ref={this.svg_ref}
                    role="img"
                    aria-label="Parallel coordinates axes"
                    onPointerDown={this.onPlotPress}
                    onPointerMove={this.notePointer}
                    onMouseMove={this.onPointerMove}
                    onMouseLeave={this.clearHover}
                  >
                    <g ref={this.svgg_ref}></g>
                  </svg>
                  {this.state.hover !== null && (
                    <div
                      className={
                        this.state.hover.x > this.frame.width / 2
                          ? `${pstyle.tooltip} ${pstyle.tooltipLeft}`
                          : pstyle.tooltip
                      }
                      style={{ left: this.state.hover.x, top: this.state.hover.y }}
                      data-testid="line-tooltip"
                    >
                      {this.state.hover.text}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </ResizableH>
        {touch && !this.state.brushed && (
          <p className={pstyle.touchHint} data-testid="touch-hint">
            {this.horizontal
              ? "Drag sideways along an axis to select. Swipe up or down to scroll."
              : "Drag up or down along an axis to select. Swipe sideways to scroll."}
          </p>
        )}
      </>
    );
  }

  /** Vertical or horizontal axes; picking what the width calls for goes back to following it. */
  private renderAxesControl(picked?: () => void): React.ReactElement {
    return (
      <fieldset className={controls.segmented} aria-label="Axes direction">
        {(["vertical", "horizontal"] as const).map((direction) => (
          <button
            key={direction}
            type="button"
            title={AXES_TITLES[direction]}
            aria-label={AXES_TITLES[direction]}
            aria-pressed={this.direction === direction}
            className={controls.iconSegment}
            onClick={() => {
              const { narrow, height, width, dimensions } = this.state;
              this.setState({
                axes: axesChoice(direction, narrow),
                height:
                  direction === this.direction
                    ? height
                    : this.heightFor(direction, dimensions.length, width),
              });
              picked?.();
            }}
          >
            {AXES_ICONS[direction]}
          </button>
        ))}
      </fieldset>
    );
  }

  /** Always available: an exact picture and a bounded density are explicit choices. */
  renderQualityControl(): React.ReactElement | null {
    const continuous = this.continuousMode();
    return (
      <Popover
        trigger={continuous ? "Continuous density" : "Exact lines"}
        label="Drawing quality"
        title="Continuous density counts every row, including while brushing; slow devices interpolate fewer image columns during gestures. Highlights stay exact."
        align="start"
        testId="render-quality-button"
      >
        {(close) => this.renderQualityChoices(close)}
      </Popover>
    );
  }

  private renderQualityChoices(close: () => void): React.ReactElement {
    const { renderQuality } = this.state;
    return (
      <fieldset className={style.colorMapGroup}>
        <legend className={style.colorMapKind}>Density rendering</legend>
        {RENDER_QUALITIES.map((quality) => (
          <label
            key={quality}
            className={style.colorMapOption}
            title={RENDER_QUALITY_LABELS[quality].title}
          >
            <input
              type="radio"
              name="hiplot-render-quality"
              checked={quality === renderQuality}
              onChange={() => {
                this.setState({ renderQuality: quality });
                close();
              }}
            />
            {RENDER_QUALITY_LABELS[quality].label}
          </label>
        ))}
      </fieldset>
    );
  }

  /** The row under the pointer is found every frame at most, from the cached pixels. */
  private hoverFrame: number | null = null;
  /** Whether a finger points at the plot: the mouse moves a tap makes come after it. */
  private touched = false;
  private notePointer = (event: React.PointerEvent<SVGSVGElement>): void => {
    this.touched = event.pointerType === "touch";
  };
  private onPlotPress = (event: React.PointerEvent<SVGSVGElement>): void => {
    this.notePointer(event);
    if (event.target instanceof Element && event.target.closest(".pplot-brush") === null) {
      this.letGoOfBrush();
    }
  };
  onPointerMove = (event: React.MouseEvent<SVGSVGElement>): void => {
    // A highlight would hide the lines a brush is being drawn or resized over;
    // a placed brush's band still highlights the line under the pointer.
    if (event.buttons !== 0 || onBrushControl(event.target)) {
      this.clearHover();
      return;
    }
    const [x, y] = d3.pointer(event.nativeEvent, mounted(this.svgg_ref));
    if (this.hoverFrame !== null) {
      cancelAnimationFrame(this.hoverFrame);
    }
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = null;
      this.hoverAt(x, y);
    });
  };
  clearHover = (): void => {
    if (this.hoverFrame !== null) {
      cancelAnimationFrame(this.hoverFrame);
      this.hoverFrame = null;
    }
    if (this.hoveredRow !== null) {
      this.hoveredRow = null;
      this.setState({ hover: null });
      this.props.setHighlighted([]);
    }
  };
  private hoveredRow: Datapoint | null = null;

  /** Highlights the selected line nearest to plot coordinates (x, y), if one is close. */
  hoverAt(x: number, y: number): void {
    const geometry = this.geometry();
    const axes = this.state.dimensions
      .map((dimension) => ({ dimension, x: this.position(dimension) }))
      .sort((a, b) => a.x - b.x);
    const right = axes.findIndex((axis) => axis.x > x);
    if (right <= 0) {
      this.clearHover();
      return;
    }
    const left = axes[right - 1];
    const leftPixels = geometry.pixels(
      left.dimension,
      this.yscale[left.dimension],
      this.props.params_def[left.dimension].numeric,
    );
    const rightPixels = geometry.pixels(
      axes[right].dimension,
      this.yscale[axes[right].dimension],
      this.props.params_def[axes[right].dimension].numeric,
    );
    const curved = this.curvedLines();
    const gap = axes[right].x - left.x;
    const fraction = Math.max(0, Math.min(1, (x - left.x) / gap));
    const t = splineParameter(fraction);
    // Neighbor axes set the spline's slopes; a missing neighbor flattens it.
    const neighborPixels = (index: number): Float32Array | null => {
      const neighbor = axes[index];
      if (!curved || neighbor === undefined) {
        return null;
      }
      return geometry.pixels(
        neighbor.dimension,
        this.yscale[neighbor.dimension],
        this.props.params_def[neighbor.dimension].numeric,
      );
    };
    const beforePixels = neighborPixels(right - 2);
    const afterPixels = neighborPixels(right + 1);
    const xBefore = axes[right - 2]?.x ?? Number.NaN;
    const xAfter = axes[right + 1]?.x ?? Number.NaN;
    const mask = this.selectionMask(geometry);
    let nearest = -1;
    let nearestDistance = this.touched ? TAP_DISTANCE_PIXELS : HOVER_DISTANCE_PIXELS;
    for (let row = 0; row < mask.length; ++row) {
      if (mask[row] === 0) {
        continue;
      }
      const yLeft = leftPixels[row];
      const yRight = rightPixels[row];
      let lineY = yLeft + (yRight - yLeft) * fraction;
      if (curved) {
        const yBefore = beforePixels === null ? Number.NaN : beforePixels[row];
        const yAfter = afterPixels === null ? Number.NaN : afterPixels[row];
        const slopeLeft = monotoneSlope(xBefore, yBefore, left.x, yLeft, axes[right].x, yRight);
        const slopeRight = monotoneSlope(left.x, yLeft, axes[right].x, yRight, xAfter, yAfter);
        lineY = splineY(t, gap, yLeft, slopeLeft, yRight, slopeRight);
      }
      const distance = Math.abs(lineY - y);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = row;
      }
    }
    if (nearest === -1) {
      this.clearHover();
      return;
    }
    const row = geometry.rows[nearest];
    const value = row[this.props.colorby];
    const text = `${this.props.render_row_text(row)} · ${this.props.colorby} ${value === undefined ? "missing" : String(value)}`;
    const { left: hoverX, top: hoverY } = this.onScreen({ x, y });
    this.setState({ hover: { x: hoverX, y: hoverY, text } });
    if (row !== this.hoveredRow) {
      this.hoveredRow = row;
      this.props.setHighlighted([row]);
    }
  }
  /**
   * Tells Python what each brushed axis selects. The fields of earlier
   * versions describe the span from the highest brush to the lowest, and
   * `brushes` lists each brush.
   */
  sendBrushExtents = _.debounce((): void => {
    this.props.sendMessage("brush_extents", () => {
      const colToScale: {
        [dimension: string]: ScaleDomainRange & { brushes: ScaleDomainRange[] };
      } = {};
      this.brushedDimensions().forEach((dimension) => {
        const scale = this.yscale[dimension];
        const spans = this.brushSpans(dimension);
        const envelope: [number, number] = [
          Math.min(...spans.map((span) => span.top)),
          Math.max(...spans.map((span) => span.bottom)),
        ];
        colToScale[dimension] = {
          ...scale_pixels_range(scale, envelope),
          brushes: spans.map((span) => scale_pixels_range(scale, [span.top, span.bottom])),
        };
      });
      return colToScale;
    });
  }, 400);
  forceHideColumn(pd: ParamDef | undefined): boolean {
    return (
      pd === undefined ||
      pd.distinct_values.length <= 1 ||
      (pd.type === ParamType.CATEGORICAL &&
        pd.distinct_values.length > this.props.categoricalMaximumValues)
    );
  }
  componentDidMount() {
    this.orientation = this.colorOrientation();
    const order = this.state.order;
    const orderIndex = (dimension: string): number => {
      const index = order.indexOf(dimension);
      return index === -1 ? order.length : index;
    };
    const dimensions = Object.keys(this.props.params_def)
      .filter((k: string) => {
        if (this.forceHideColumn(this.props.params_def_unfiltered[k]) || this.state.hide.has(k)) {
          return false;
        }
        const scale = this.createScale(k);
        if (scale !== null) {
          this.yscale[k] = scale;
        }
        return true;
      })
      .reverse()
      .sort((a, b) => orderIndex(a) - orderIndex(b));
    const width = mounted(this.root_ref).offsetWidth;
    const narrow = isNarrowPlot(width, false);
    const direction = axesDirection(this.state.axes, narrow);
    const height = readState(
      this.props.persistentState,
      "height",
      isNumber,
      this.heightFor(direction, dimensions.length, width),
    );
    mounted(this.resizable_ref).setHeight(height);
    this.setState(
      { width, narrow, height, dimensions, order: Array.from(dimensions) },
      this.initParallelPlot.bind(this),
    );

    this.props.context_menu_ref?.current?.addCallback(this.columnContextMenu.bind(this), this);
  }
  columnContextMenu(column: string, cm: HTMLDivElement) {
    if (!this.can_restore_axis(column)) {
      return;
    }
    const restore_btn = $(`<a class="dropdown-item" href="#">Restore in Parallel Plot</a>`);
    restore_btn.on("click", (event) => {
      this.restore_axis(column);
      event.preventDefault();
    });
    $(cm).append(restore_btn);
  }

  position(d: string): number {
    if (this.state.dragging && d === this.state.dragging.col) {
      return this.state.dragging.pos;
    }
    return this.xPosition(d);
  }

  private showContextMenu(pageX: number, pageY: number, dimension: string): boolean {
    const menu = this.props.context_menu_ref?.current;
    if (!menu) {
      return false;
    }
    menu.show(pageX, pageY, dimension);
    return true;
  }

  initParallelPlot() {
    const me = this;

    // Foreground canvas for the lines: WebGL2 when available, Canvas 2D otherwise
    const foregroundCanvas = mounted(this.foreground_ref);
    // Not passive: a horizontal gesture over the plot scrolls the axes, not the page.
    mounted(me.root_ref).addEventListener("wheel", me.onWheel, { passive: false });
    mounted(me.root_ref).addEventListener("contextmenu", preventNativeMenu);
    me.autoscroll = new HorizontalAutoscroll(
      mounted(me.root_ref),
      (pixels) => {
        mounted(me.scroller_ref).scrollLeft += pixels;
      },
      // Stacked axes scroll up and down, as the browser's own autoscroll does.
      () => {
        const scroller = mounted(me.scroller_ref);
        return scroller.scrollWidth > scroller.clientWidth;
      },
      (active) => {
        mounted(me.root_ref).classList.toggle(pstyle.autoscrolling, active);
        if (active) {
          me.clearHover();
        }
      },
    );
    me.webgl = WebGLLineRenderer.create(foregroundCanvas);
    if (me.webgl === null) {
      const foreground = foregroundCanvas.getContext("2d");
      if (foreground === null) {
        throw new Error("Neither WebGL2 nor Canvas 2D is available");
      }
      foreground.globalCompositeOperation = "destination-over";
      me.foreground = foreground;
    }
    const workerCanvas = document.createElement("canvas");
    workerCanvas.style.visibility = "hidden";
    mounted(this.highlighted_ref).before(workerCanvas);
    me.workerCanvas = workerCanvas;
    // Lines draw on the render worker: start it now, while the page lays the plot out.
    me.lineWorker()?.start();
    // Highlight canvas for temporary interactions
    const highlighted = mounted(this.highlighted_ref).getContext("2d");
    if (highlighted === null) {
      throw new Error("Canvas 2D is not available");
    }
    me.highlighted = highlighted;

    // Load the data and visualization
    function redraw_axis(): boolean {
      // Extract the list of numerical dimensions and create a scale for each.
      me.xscale.domain(me.state.dimensions);

      // Add a group element for each dimension.
      function create_drag_beh(): d3.DragBehavior<SVGElement, string, unknown> {
        return d3
          .drag<SVGElement, string>()
          .container(() => mounted(me.svgg_ref))
          .on("start", (_event, d: string) => {
            me.interacting = true;
            me.setState({
              dragging: {
                col: d,
                pos: me.xPosition(d),
                origin: me.xPosition(d),
                dragging: false,
              },
            });
            me.lineCanvases().style("opacity", "0.35");
          })
          .on("drag", function (this: SVGElement, event: { dx: number }, d: string) {
            const eventdx = event.dx;
            const brushEl = d3.select(this).select(`.${pstyle.brush}`);
            me.setState(
              (prevState) => {
                if (!prevState.dragging) {
                  return null;
                }
                return {
                  dragging: {
                    col: d,
                    pos: Math.min(me.contentW, Math.max(0, prevState.dragging.pos + eventdx)),
                    origin: prevState.dragging.origin,
                    dragging: true,
                  },
                };
              },
              () => {
                // Feedback for axis deletion if dropped
                if (!me.state.dragging) {
                  return;
                }
                if (me.draggedOut(me.state.dragging.pos)) {
                  brushEl.style("fill", "red");
                } else {
                  brushEl.style("fill", null);
                }
              },
            );

            const new_dimensions = Array.from(me.state.dimensions);
            new_dimensions.sort((a, b) => me.position(a) - me.position(b));
            if (!new_dimensions.every((val, idx) => val === me.state.dimensions[idx])) {
              me.setState({ dimensions: new_dimensions });
            }
            me.dimensions_dom?.attr("transform", (dim) => `translate(${me.position(dim)})`);
          })
          .on("end", function (this: SVGElement, event, d: string) {
            me.interacting = false;
            if (!me.state.dragging) {
              me.lineCanvases().style("opacity", null);
              return;
            }
            if (!me.state.dragging.dragging) {
              const touch: Touch | undefined = event.sourceEvent.changedTouches?.[0];
              if (touch !== undefined) {
                // A tap opens the axis's menu, as on its title; a touch the browser took does not.
                if (event.sourceEvent.type === "touchend") {
                  event.sourceEvent.preventDefault();
                  me.showContextMenu(touch.pageX, touch.pageY, d);
                }
              } else {
                // no movement, invert axis
                me.toggleInvertAxis(d);
                me.update_ticks();
              }
            } else if (me.draggedOut(me.state.dragging.pos)) {
              // remove axis if dragged all the way left
              me.remove_axis(d);
            } else {
              const dimensionGroup = this.closest(".dimension");
              me.setState({ order: Array.from(me.state.dimensions), dragging: null }, () => {
                // reorder axes
                d3.select(dimensionGroup)
                  .transition()
                  .attr("transform", `translate(${me.xPosition(d)})`);
                me.update_ticks();
              });
            }

            // rerender
            me.lineCanvases().style("opacity", null);
            me.setState({ dragging: null });
          });
      }
      me.dimensions_dom?.remove();
      const dimensions_dom = d3
        .select(mounted(me.svgg_ref))
        .selectAll<SVGGElement, string>(".dimension")
        // reverse the order so that the tooltips appear on top of the axis ticks
        .data(me.state.dimensions.slice().reverse())
        .enter()
        .append<SVGGElement>("svg:g")
        .attr("class", "dimension")
        .attr("transform", (d) => `translate(${me.xPosition(d)})`);
      me.dimensions_dom = dimensions_dom;

      // Add an axis and title.
      dimensions_dom
        .append<SVGGElement>("svg:g")
        .attr("class", pstyle.axis)
        .attr("transform", "translate(0,0)")
        .each(function (this: SVGGElement, d) {
          d3.select(this).call(me.get_axis(d));
        })
        .append("text")
        .text((dim) => {
          const pd = me.props.params_def[dim];
          return labelTextFromHtml(pd.label_html, pd.name);
        })
        .attr("data-dimension", (dim) => dim)
        .classed("pplot-label", true)
        .classed("label-name", true)
        .classed(style.axisLabelText, true)
        .classed(pstyle.pplotLabel, true)
        .style("text-decoration", (dim) => (me.isInverted(dim) ? "underline" : null))
        .each(function (this: SVGTextElement, dim) {
          const pd = me.props.params_def[dim];
          const hint = "click to invert, drag to move, right-click for options";
          d3.select(this)
            .append("title")
            .text(`${labelTextFromHtml(pd.label_html, pd.name)} (${hint})`);
        });
      // A transparent band along each title, wider than its letters: the
      // title is easy to grab, drag and right-click.
      dimensions_dom
        .select<SVGGElement>(`.${pstyle.axis}`)
        .insert("rect", ".pplot-label")
        .classed(pstyle.titleHit, true)
        .classed("pplot-label-hit", true)
        .attr("x", -TITLE_HIT_PADDING);
      me.updateAxisTitlesAnglesAndFontSize();
      const titles = dimensions_dom.selectAll<SVGElement, string>(".pplot-label, .pplot-label-hit");
      // A finger scrolls from a title, and moves the axis by its grip.
      titles.call(create_drag_beh().touchable(() => false));
      titles.each(function (this: SVGElement, dim) {
        // A tap on it opens the axis's menu.
        listenTaps(this, (touch, event) => {
          if (me.showContextMenu(touch.pageX, touch.pageY, dim)) {
            // The click that would follow closes the menu.
            event.preventDefault();
          }
        });
      });
      // Right-clicking anywhere on an axis's column (title, grip, ticks,
      // brush band) opens its menu.
      dimensions_dom.on("contextmenu", (event: MouseEvent, dim: string) => {
        if (me.showContextMenu(event.pageX, event.pageY, dim)) {
          event.preventDefault();
          event.stopPropagation();
        }
      });

      // A grip above each axis: a second, more visible handle to drag it by.
      const grips = dimensions_dom
        .append<SVGElement>("svg:g")
        .classed(pstyle.grip, true)
        .classed("pplot-grip", true);
      grips
        .append("title")
        .text(
          me.horizontal
            ? "Drag to move this axis; click to invert it"
            : "Drag to move this axis, or out of the plot to hide it; click to invert it",
        );
      const reach = GRIP_TOUCH_REACH[me.direction];
      grips
        .append("rect")
        .classed(pstyle.gripReach, true)
        .attr("x", reach.left)
        .attr("y", reach.top)
        .attr("width", GRIP_TOUCH_SIZE)
        .attr("height", GRIP_TOUCH_SIZE);
      grips.append("rect").attr("x", -11).attr("y", -8).attr("width", 22).attr("height", 16);
      for (const cx of [-2.5, 2.5]) {
        for (const cy of [-3.5, 0, 3.5]) {
          grips.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 1.1);
        }
      }
      grips.call(create_drag_beh());
      me.placeGrips();

      // A brush band along each axis: drag on it to draw, move, resize or remove brushes.
      const brushBands = dimensions_dom
        .append<SVGGElement>("svg:g")
        .classed(pstyle.brush, true)
        .classed("pplot-brush", true);
      brushBands
        .append("rect")
        .classed("overlay", true)
        .attr("x", me.horizontal ? STACKED_BAND_X : -BRUSH_WIDTH / 2)
        .attr("width", BRUSH_WIDTH)
        .append("title")
        .text("Drag along the axis to add a brush; click to remove all its brushes");
      brushBands.call(me.brushDrag);
      brushBands.each(function (this: SVGGElement, dimension) {
        me.listenBrushTouches(this, dimension);
      });
      brushBands
        .on("pointerenter", (event: PointerEvent, dimension: string) => {
          // A finger never rests before it brushes: its axis's column is warmed
          // at once, its blocks drawn by its first move, as a tap draws none.
          if (event.pointerType === "touch") me.warmBrushColumn(dimension);
          else me.prepareBrushFocus(dimension);
        })
        .on("pointerleave", () => me.cancelBrushPreparation());
      me.drawBrushes();
      me.drawFlowBadgesAgain();
      return me.fitTickLabels();
    }

    function brush(publish: boolean): Promise<void> {
      /**
       * Called whenever a brush changes. Asks the brush worker for the
       * selected rows and draws their lines once they arrive; with `publish`,
       * also draws every brush and hands the selection to HiPlot, which
       * updates the other displays (done when a brush gesture ends). A
       * gesture's moves draw their brush themselves (see
       * continueBrushGesture), ahead of the selection.
       */
      me.props.context_menu_ref?.current?.hide();
      if (publish) me.drawBrushes();
      const actives = me.brushedDimensions();
      if (me.state.brushed !== actives.length > 0) {
        me.setState({ brushed: actives.length > 0 });
      }

      me.markBrushedTitles(actives);

      // Lines within the brushes: in any brush of each brushed axis, selected on the brush worker.
      const selections = me.brushSelections(actives);
      const masks = me.brushSelection();
      const epoch = me.selectionEpoch;
      const focus = me.brushBlocks() ? me.focusDimension : null;
      return masks.select(selections, focus, publish).then((result) => {
        if (me.currentBrushResult(masks, epoch, result)) {
          me.showBrushSelection(masks, actives, selections, result);
        }
      });
    }

    me.compute_dimensions();
    me.restoreBrushes();
    if (redraw_axis()) {
      me.redrawLines();
    }

    me.pplot = {
      redraw_axis: redraw_axis,
      brush: brush,
    };

    // Initial selection and full foreground
    void brush(true);
    me.sendBrushExtents();
  }

  /** The ranges each brushed axis selects. */
  private brushSelections(
    actives: ReadonlyArray<string> = this.brushedDimensions(),
  ): Map<string, AxisSelection> {
    return new Map(actives.map((dimension) => [dimension, this.axisRanges(dimension)]));
  }

  /**
   * Whether `result` still applies: requested over the rows shown, from the
   * brush selection in use, since the last selection made elsewhere.
   */
  private currentBrushResult(
    masks: BrushSelection,
    epoch: number,
    result: SelectionResult | null,
  ): result is SelectionResult {
    return (
      result !== null &&
      this.masks === masks &&
      masks.rows === this.props.rows_filtered &&
      this.selectionEpoch === epoch
    );
  }

  /**
   * Draws a brush selection the brush worker returned; when its request
   * publishes, also hands it to HiPlot, which updates the other displays.
   */
  private showBrushSelection(
    masks: BrushSelection,
    actives: string[],
    selections: ReadonlyMap<string, AxisSelection>,
    result: SelectionResult,
  ): void {
    const { mask, count } = result;
    const previous = this.liveBrushMask?.mask;
    const canvasSelection =
      this.webgl === null && !this.continuousMode() && !this.linesOnWorker()
        ? masks.selectedRows(mask)
        : null;
    this.updateFlowBadges(new Set(actives), mask);
    this.liveBrushMask = { rows: masks.rows, mask, count, version: result.version };
    // Nothing reads the replaced mask now: frames carrying it were copied, and the badges hold this one.
    if (previous !== undefined && previous !== mask) masks.recycle(previous);
    // Passing rows belong to this selection: a request without a focus leaves none to draw blocks from.
    this.brushPassing = result.passing;
    this.maskMemo = null;
    this.drawnSelection = canvasSelection;
    this.redrawLines();
    if (!result.publish) return;
    const selected = canvasSelection ?? masks.selectedRows(mask);
    const filters = Array.from(selections.values(), (selection) => anyOfRanges(selection));
    this.drawnSelection = selected;
    if (this.props.asserts) {
      this.assertPixelSelectionMatches(actives, filters, selected);
    }
    this.publishedSelection = selected;
    this.props.setSelected(selected, {
      type: FilterType.All,
      data: filters,
    });
  }

  /** What the brushes of one axis select, one value range per brush that selects any value. */
  private axisRanges(dimension: string): FilterRange[] {
    const scale = this.yscale[dimension];
    return this.brushSpans(dimension).flatMap((span) => {
      const range = brushRange(dimension, scale_pixels_range(scale, [span.top, span.bottom]));
      return range === null ? [] : [range];
    });
  }

  /**
   * Debug check, off unless the `asserts` prop is set: rows selected by value
   * must match the rows whose cached pixels fall inside the brushes, within one
   * pixel.
   */
  private assertPixelSelectionMatches(
    actives: string[],
    filters: Filter[],
    selected: Datapoint[],
  ): void {
    const geometry = this.geometry();
    const columns = actives.map((dimension) => ({
      spans: this.brushSpans(dimension),
      pixels: geometry.pixels(
        dimension,
        this.yscale[dimension],
        this.props.params_def[dimension].numeric,
      ),
    }));
    const insideBrushes = (index: number, tolerance: number): boolean =>
      columns.every(({ spans, pixels }) => {
        const position = pixels[index];
        return spans.some(
          (span) => span.top + tolerance <= position && position <= span.bottom - tolerance,
        );
      });
    const rows = geometry.rows;
    const selected_pixels_minset = rows.filter((_row, index) => insideBrushes(index, 1));
    const selected_pixels_maxset = rows.filter((_row, index) => insideBrushes(index, -1));
    const missed = _.difference(selected_pixels_minset, selected);
    const overselected = _.difference(selected, selected_pixels_maxset);
    if (overselected.length || missed.length) {
      console.error(
        `Warning! Filter on ${actives.join(" ")} (`,
        filters,
        ") does not match actually selected rows",
        " Computed rows with filter:",
        selected,
        " Missed:",
        missed,
        " Falsely selected:",
        overselected,
      );
    }
  }

  /** A hand-flipped axis keeps its orientation; others follow the color. */
  isInverted(k: string): boolean {
    if (this.state.invert.has(k)) {
      return true;
    }
    return !this.state.upright.has(k) && this.orientation.inverted.has(k);
  }

  colorOrientation(): ColorOrientation {
    return colorOrientation(this.props.rows_filtered, this.props.params_def, this.props.colorby);
  }

  /**
   * Faces the axes to the new color column. A categorical axis whose order
   * changed loses its brushes: they span positions, which now hold other
   * categories.
   */
  reorient(): void {
    this.orientation = this.colorOrientation();
    let brushesDropped = false;
    for (const dimension of this.state.dimensions) {
      const scale = this.createScale(dimension);
      if (scale === null) {
        continue;
      }
      const previous = this.yscale[dimension];
      const reordered =
        previous?.kind === "categorical" &&
        scale.kind === "categorical" &&
        previous.domain().join(" ") !== scale.domain().join(" ");
      if (reordered && this.brushes.delete(dimension)) {
        brushesDropped = true;
      }
      this.yscale[dimension] = scale;
    }
    this.underlineInvertedTitles();
    this.update_ticks();
    if (brushesDropped) {
      this.commitBrushes();
    }
  }

  /** Titles of inverted axes are underlined. */
  private underlineInvertedTitles(): void {
    d3.select(mounted(this.root_ref))
      .selectAll<SVGTextElement, string>(`.${pstyle.pplotLabel}`)
      .style("text-decoration", (dimension) => (this.isInverted(dimension) ? "underline" : null));
  }

  setScaleRange(k: string, inverted: boolean = this.isInverted(k)) {
    this.yscale[k].range(inverted ? [0, this.h] : [this.h, 0]);
  }

  createScale(k: string): ParamScale | null {
    const pd = this.props.params_def[k];
    if (pd === undefined) {
      return null;
    }
    const categories = this.orientation.categoryOrder.get(k);
    const scale =
      categories === undefined
        ? create_d3_scale(pd)
        : Object.assign(d3_scale_categorical_ordered(categories), { paramType: pd.type });
    scale.range(this.isInverted(k) ? [0, this.h] : [this.h, 0]);
    return scale;
  }

  /** Whether an axis dropped at `position` is out of the plot, which hides it. */
  private draggedOut(position: number): boolean {
    // Stacked axes are moved by a finger along the page: overshooting must not lose one.
    return !this.horizontal && (position < 12 || position > this.contentW - 12);
  }

  /** The grip sits between an axis and its title, or before the title of a horizontal axis. */
  private placeGrips(): void {
    const place = this.horizontal
      ? `translate(${STACKED_TITLE_X}, ${this.h - 4}) rotate(-90)`
      : `translate(0, ${GRIP_OFFSET_Y})`;
    this.dimensions_dom?.selectAll(".pplot-grip").attr("transform", place);
  }

  /**
   * Axis titles run up and to the right at a fixed angle from the top of each
   * axis, truncated with an ellipsis to what fits above the plot and inside its
   * right edge; the full name is in the tooltip.
   */
  updateAxisTitlesAnglesAndFontSize() {
    const svgWidth = this.axisLayout().contentWidth;
    const leftMargin = this.m[3];
    const angle = (TITLE_ANGLE_DEGREES * Math.PI) / 180;
    const me = this;
    const horizontal = this.horizontal;
    const place = horizontal
      ? `translate(${STACKED_TITLE_X}, ${this.h - STACKED_TITLE_START}) rotate(-90)`
      : `translate(${TITLE_START_X}, ${TITLE_START_Y}) rotate(${-TITLE_ANGLE_DEGREES})`;
    this.placeGrips();
    this.dimensions_dom?.selectAll<SVGTextElement, string>(".pplot-label").each(function (
      this: SVGTextElement,
      dim,
    ) {
      const pd = me.props.params_def[dim];
      const fullText = labelTextFromHtml(pd.label_html, pd.name);
      const axisX = leftMargin + me.position(dim);
      const roomRight = (svgWidth - axisX - TITLE_START_X - 4) / Math.cos(angle);
      const maxLength = horizontal
        ? Math.max(24, me.h - STACKED_TITLE_START)
        : Math.max(24, Math.min(TITLE_MAX_PIXELS, roomRight));
      this.setAttribute("x", "0");
      this.setAttribute("y", "0");
      this.setAttribute("text-anchor", "start");
      this.setAttribute("dominant-baseline", horizontal ? "central" : "auto");
      this.setAttribute("transform", place);
      const length = fitText(this, fullText, maxLength);
      const hit = this.previousElementSibling;
      if (hit instanceof SVGRectElement && hit.classList.contains("pplot-label-hit")) {
        const height = horizontal ? STACKED_TITLE_HIT_HEIGHT : TITLE_HIT_HEIGHT;
        hit.setAttribute("width", String(length + 2 * TITLE_HIT_PADDING));
        hit.setAttribute("height", String(height));
        hit.setAttribute("y", String(-height / 2 - (horizontal ? 0 : 4)));
        hit.setAttribute("transform", place);
      }
    });
  }

  /**
   * Cuts tick labels longer than TICK_LABEL_MAX_PIXELS (their full text goes
   * in a tooltip) and lays the axes out again when the widest label changed,
   * which it returns: the lines are then to be drawn again.
   */
  private fitTickLabels(): boolean {
    if (this.horizontal) {
      this.placeStackedLabels();
      return false;
    }
    let widest = 0;
    this.dimensions_dom
      ?.selectAll<SVGTextElement, AxisValue>(`.${pstyle.axis} .tick text`)
      .each(function (this: SVGTextElement) {
        const fullText = this.firstChild?.textContent ?? "";
        const length = fitText(this, fullText, TICK_LABEL_MAX_PIXELS);
        if (this.firstChild?.textContent !== fullText) {
          d3.select(this).append("title").text(fullText);
        }
        widest = Math.max(widest, length);
      });
    if (Math.abs(widest - this.tickLabelWidth) > 0.5) {
      // At once, so the first picture already has its final layout. The next
      // pass measures the same labels, which ends the recursion.
      this.tickLabelWidth = widest;
      this.layOut();
      return true;
    }
    snapTextsToDevicePixels(
      mounted(this.root_ref).querySelectorAll<SVGTextElement>(`.${pstyle.axis} .tick text`),
      this.pixelRatio,
    );
    return false;
  }

  /**
   * Tick labels of horizontal axes: upright text centered under its tick, kept
   * within the frame. Categories are cut to the room between two of them, and
   * where labels would still run into each other only every second, third...
   * one shows.
   */
  private placeStackedLabels(): void {
    const ratio = this.pixelRatio;
    const measure = this.textMeasure(TICK_FONT_WEIGHT, TICK_FONT_PIXELS);
    const axes: { text: SVGTextElement; center: number; length: number }[][] = [];
    this.dimensions_dom?.each((dimension, index, nodes) => {
      const scale = this.yscale[dimension];
      const pitch =
        scale.kind === "categorical" && scale.domain().length > 1
          ? this.h / (scale.domain().length - 1)
          : Number.POSITIVE_INFINITY;
      const longest = Math.min(
        TICK_LABEL_MAX_PIXELS,
        Math.max(STACKED_LABEL_MIN_PIXELS, pitch - STACKED_LABEL_GAP),
      );
      const labels: (typeof axes)[number] = [];
      d3.select(nodes[index])
        .selectAll<SVGTextElement, AxisValue>(`.${pstyle.axis} .tick text`)
        .each(function (this: SVGTextElement, value) {
          const fullText = this.textContent ?? "";
          // Measured off the page: a label hidden for now measures as nothing there,
          // and each read after a write lays the page out.
          const { text, width } = fitWithMeasure(fullText, longest, measure);
          if (text !== fullText) {
            this.textContent = text;
            d3.select(this).append("title").text(fullText);
          }
          labels.push({ text: this, center: scale(value), length: width });
        });
      axes.push(labels);
    });
    for (const labels of axes) {
      for (const label of labels) {
        // Its left end on screen, from the frame's left edge, on a device pixel.
        const centered = this.frame.width - this.m[0] - label.center - label.length / 2;
        const rightmost = Math.max(2, this.frame.width - label.length - 2);
        const left = Math.round(Math.min(rightmost, Math.max(2, centered)) * ratio) / ratio;
        // d3 sets the text's x (`-TICK_LABEL_OFFSET`) anew on every redraw; this undoes it.
        const along = centered - left - TICK_LABEL_OFFSET;
        label.text.setAttribute(
          "transform",
          `translate(${STACKED_TICK_BASELINE - TICK_FONT_DESCENT}, ${along}) rotate(-90)`,
        );
        label.center += centered - left;
      }
      labels.sort((a, b) => a.center - b.center);
      const step = labelStep(labels, STACKED_LABEL_GAP);
      labels.forEach((label, position) => {
        label.text.classList.toggle(pstyle.tickCrowded, position % step !== 0);
      });
    }
  }

  /**
   * Where the axes go: the first axis leaves room for its tick labels, axes
   * are spread over the available width but never closer than their labels
   * allow, and the last one keeps room for its title. Wider than the
   * container, the plot scrolls sideways.
   */
  axisLayout(): AxesLayout {
    const count = this.state.dimensions.length;
    if (this.horizontal) {
      return stackedLayout(count, this.state.height);
    }
    const labelRoom = this.tickLabelWidth + TICK_LABEL_OFFSET;
    const first = Math.max(MIN_FIRST_AXIS_X, labelRoom + 4 - this.m[3]);
    const fixed = this.m[3] + first + LAST_TITLE_ROOM + this.m[1];
    const spacing =
      count <= 1 ? 0 : Math.max(labelRoom + AXIS_GAP, (this.state.width - fixed) / (count - 1));
    return {
      first,
      spacing,
      contentWidth: Math.max(this.state.width, Math.ceil(fixed + spacing * (count - 1))),
    };
  }

  /**
   * Draws the brushes of every axis, or of `only`: their bands, the value tags
   * at their edges, and the tick labels, hidden outside the brushes.
   */
  private drawBrushes(only?: string): void {
    const me = this;
    this.dimensions_dom
      ?.filter((dimension) => only === undefined || dimension === only)
      .each(function (this: SVGGElement, dimension) {
        const spans = me.brushSpans(dimension);
        const group = d3.select<SVGGElement, string>(this);
        me.drawBrushBands(group.select<SVGGElement>(`.${pstyle.brush}`), dimension, spans);
        me.drawBrushTags(group, dimension, spans);
        // Tick labels outside every brush are hidden.
        const texts = group.selectAll<SVGTextElement, AxisValue>(".tick text");
        if (spans.length === 0) {
          texts.classed(pstyle.tickSelected, false).style("display", null);
          return;
        }
        const scale = me.yscale[dimension];
        texts.classed(pstyle.tickSelected, true).style("display", (value) => {
          const position = scale(value);
          return spans.some((span) => span.top <= position && position <= span.bottom)
            ? null
            : "none";
        });
      });
  }

  /** The bands of an axis's brushes, each with a resize handle along its top and bottom edges. */
  private drawBrushBands(
    group: d3.Selection<SVGGElement, string, null, undefined>,
    dimension: string,
    spans: ReadonlyArray<DrawnBrush>,
  ): void {
    // Placed on every draw: the axis line moves with the device pixel ratio.
    group.attr("transform", `translate(${axisLineOffset(window.devicePixelRatio)}, 0)`);
    group.select(".overlay").attr("height", this.h);
    const width = this.horizontal ? STACKED_BRUSH_WIDTH : BRUSH_WIDTH;
    const active = this.activeBrush(dimension);
    const bands = group
      .selectAll<SVGGElement, DrawnBrush>(".pplot-brush-band")
      .data(spans, (span) => String(span.id))
      .join((enter) => {
        const band = enter
          .append("g")
          .classed("pplot-brush-band", true)
          .attr("data-brush-id", (span) => span.id)
          .on("pointerenter", (event: PointerEvent, span) => {
            // A finger picks a brush with a tap instead.
            if (event.pointerType !== "touch") this.hoverBrush(dimension, span.id, true);
          })
          .on("pointerleave", (event: PointerEvent, span) => {
            if (event.pointerType !== "touch") this.hoverBrush(dimension, span.id, false);
          });
        band
          .append("rect")
          .classed("selection", true)
          .attr("x", -width / 2)
          .attr("width", width)
          .append("title")
          .text(
            "Drag to move this brush, drag an edge to resize it, click to remove it; " +
              "click the axis outside its brushes to remove them all",
          );
        for (const edge of ["top", "bottom"]) {
          band
            .append("rect")
            .classed("handle", true)
            .attr("data-edge", edge)
            .attr("x", -width / 2)
            .attr("width", width);
          band
            .append("rect")
            .classed(pstyle.edgeGrip, true)
            .attr("data-grip", edge)
            .attr("x", -EDGE_GRIP_LENGTH / 2)
            .attr("width", EDGE_GRIP_LENGTH)
            .attr("height", EDGE_GRIP_THICKNESS)
            .attr("rx", EDGE_GRIP_THICKNESS / 2);
        }
        const remove = band.append("g").classed(pstyle.brushRemove, true);
        remove.append("circle").attr("r", REMOVE_RADIUS);
        remove.append("path").attr("d", "M-3.5 -3.5 3.5 3.5M3.5 -3.5 -3.5 3.5");
        return band;
      })
      .classed(pstyle.brushActive, (span) => span.id === active);
    const reach = edgeBands(spans, MOUSE_EDGE_REACH);
    bands
      .select(".selection")
      .attr("y", (span) => span.top)
      .attr("height", (span) => span.bottom - span.top);
    for (const edge of ["top", "bottom"] as const) {
      bands
        .select(`.handle[data-edge='${edge}']`)
        .attr("y", (_span, index) => reach[index][edge].top)
        .attr("height", (_span, index) => reach[index][edge].bottom - reach[index][edge].top);
      bands
        .select(`[data-grip='${edge}']`)
        .attr("y", (span) => span[edge] - EDGE_GRIP_THICKNESS / 2);
    }
    const picked = this.brushGesture === null && this.hoveredBrush === null;
    bands
      .select(`.${pstyle.brushRemove}`)
      .style("display", (span) => (picked && span.id === active ? null : "none"))
      .attr("transform", (span) => `translate(0, ${(span.top + span.bottom) / 2})`);
  }

  /**
   * How many ticks the values in brush tags are precise to. A vertical axis
   * has enough of its own; a finger along a short horizontal one moves a
   * value by far less than one of its few ticks.
   */
  private tagTickCount(): number {
    return this.horizontal ? Math.round(this.h / STACKED_TAG_STEP_PIXELS) : tickCountFor(this.h);
  }

  /**
   * Value tags at the top and bottom edges of each brush, placed by
   * `placeBrushTags`: outside the brush where there is room, inside it where
   * an axis end or a neighboring brush leaves none, never overlapping.
   */
  private drawBrushTags(
    group: d3.Selection<SVGGElement, string, null, undefined>,
    dimension: string,
    spans: ReadonlyArray<DrawnBrush>,
  ): void {
    const scale = this.yscale[dimension];
    const active = this.activeBrush(dimension);
    // Dimmed, so that it is clear which tags belong to the brush being handled
    // where brushes overlap; one that was only picked leaves the others readable.
    const dims = this.brushGesture !== null || this.hoveredBrush !== null;
    const measure = this.tagTextMeasure();
    const labels: BrushTag[] = [];
    if (spans.length > 0 && scale !== undefined) {
      // A categorical brush is tagged with its highest and lowest category, a continuous one
      // with the values at its edges.
      const texts = spans.map((span): TagTexts => {
        if (scale.kind === "categorical") {
          const range = scale_pixels_range(scale, [span.top, span.bottom]);
          return categoryTagTexts(range.type === ParamType.CATEGORICAL ? range.values : [], scale);
        }
        const format =
          scale.paramType === ParamType.TIMESTAMP
            ? formatTimestamp
            : valueFormatter(scale, this.tagTickCount(), this.axisStyleOf(dimension));
        return { top: format(scale.invert(span.top)), bottom: format(scale.invert(span.bottom)) };
      });
      const tagSize = (text: string): number =>
        this.horizontal ? tagWidth(text, measure) : BRUSH_TAG_HEIGHT;
      const tagged = spans.map((span, index) => {
        const { top, bottom } = texts[index];
        return {
          ...span,
          topTag: tagSize(top),
          bottomTag: bottom === null ? null : tagSize(bottom),
        };
      });
      const placed = placeBrushTags(tagged, {
        gap: BRUSH_TAG_GAP,
        min: this.horizontal ? -this.m[0] : 0,
        max: this.h + this.m[2],
      });
      for (const tag of placed) {
        const text = texts[tag.brush];
        labels.push({
          key: `${spans[tag.brush].id}:${tag.edge}`,
          brush: spans[tag.brush].id,
          edge: tag.edge,
          y: tag.center,
          inside: tag.inside,
          text: tag.edge === "top" ? text.top : (text.bottom ?? text.top),
        });
      }
    }
    const tags = group
      .selectAll<SVGGElement, BrushTag>(`.${pstyle.brushTag}`)
      .data(labels, (label) => label.key)
      .join((enter) => {
        const tag = enter.append("g").classed(pstyle.brushTag, true);
        tag
          .append("rect")
          .attr("height", BRUSH_TAG_HEIGHT)
          .attr("rx", BRUSH_TAG_HEIGHT / 2);
        tag
          .append("text")
          .classed(pstyle.brushRange, true)
          .classed("pplot-brush-range", true)
          .attr("text-anchor", "middle")
          .attr("dominant-baseline", "central");
        return tag;
      })
      .attr("data-edge", (label) => label.edge)
      .attr("data-inside", (label) => String(label.inside))
      .attr("transform", (label) => {
        const x =
          axisLineOffset(window.devicePixelRatio) +
          (this.brushGesture?.touch === true && label.brush === active
            ? this.besideFinger(dimension, tagWidth(label.text, measure))
            : 0);
        return `translate(${x}, ${label.y})${this.horizontal ? " rotate(-90)" : ""}`;
      })
      .classed(pstyle.tagActive, (label) => label.brush === active)
      .classed(pstyle.tagDimmed, (label) => dims && active !== null && label.brush !== active);
    // The active brush's tags go on top of the axis's other elements, unless they
    // already are its last children: moving a node costs a layout on every move.
    const raised = tags.filter((label) => label.brush === active).nodes();
    const parent = raised[0]?.parentNode;
    if (parent !== undefined && parent !== null) {
      const last = Array.from(parent.childNodes).slice(-raised.length);
      if (raised.some((node, index) => last[index] !== node)) {
        for (const node of raised) parent.appendChild(node);
      }
    }
    tags.each(function (this: SVGGElement, label) {
      // A drag changes a tag's text on few frames: it is measured and set only then.
      if (brushTagTexts.get(this) === label.text) return;
      brushTagTexts.set(this, label.text);
      const text = d3.select(this).select<SVGTextElement>("text").node();
      if (text === null) {
        throw new Error("Brush tag lost its text");
      }
      text.textContent = fitWithMeasure(label.text, BRUSH_TAG_MAX_PIXELS, measure).text;
      const width = tagWidth(label.text, measure);
      d3.select(this)
        .select("rect")
        .attr("x", -width / 2)
        .attr("y", -BRUSH_TAG_HEIGHT / 2)
        .attr("width", width);
    });
  }

  /**
   * How far across the axis the tags of a brush under a finger move out of its
   * way: above a horizontal axis, left of a vertical one or right of it where
   * the frame ends.
   */
  private besideFinger(dimension: string, tagWidth: number): number {
    const half = (this.horizontal ? BRUSH_TAG_HEIGHT : tagWidth) / 2;
    const offset = FINGER_CLEARANCE + half;
    const start = this.xPosition(dimension) + this.m[3] - this.scrollLeft - offset - half;
    return start >= 0 ? -offset : offset;
  }

  /** The brushes and selection the flow badges were last drawn for. */
  private lastFlow: { brushed: ReadonlySet<string>; mask: Uint8Array } | null = null;
  /** Whether an axis may show flow badges, which a selection without flows must remove. */
  private flowBadgesDrawn = false;
  /** Each row's category on a categorical axis, kept while the rows and categories are. */
  private categoryIndexCache = new Map<
    string,
    { rows: ReadonlyArray<Datapoint>; categories: ReadonlyArray<string>; indices: Int32Array }
  >();
  private categoryIndicesOf(
    dimension: string,
    rows: ReadonlyArray<Datapoint>,
    categories: ReadonlyArray<string>,
  ): Int32Array {
    const cached = this.categoryIndexCache.get(dimension);
    if (cached !== undefined && cached.rows === rows && cached.categories === categories) {
      return cached.indices;
    }
    const indices = categoryIndices(rows, dimension, categories);
    this.categoryIndexCache.set(dimension, { rows, categories, indices });
    return indices;
  }

  /**
   * Flow badges on the categorical axes next to brushed ones: how many
   * selected rows go through each category, and the way they flow from the
   * brush. Updated with the selection on every frame of a brush drag.
   */
  private updateFlowBadges(brushed: ReadonlySet<string>, mask: Uint8Array): void {
    this.lastFlow = { brushed, mask };
    const flows = new Map(
      flowAxes(
        this.state.dimensions,
        brushed,
        (dimension) => this.yscale[dimension]?.kind === "categorical",
      ).map((flow) => [flow.dimension, flow.from]),
    );
    // Without badges to draw or remove, a brush move's selection touches no axis.
    if (flows.size === 0 && !this.flowBadgesDrawn) return;
    this.flowBadgesDrawn = flows.size > 0;
    const rows = this.brushSelection().rows;
    const measure = this.textMeasure(FLOW_FONT_WEIGHT, FLOW_FONT_PIXELS);
    const horizontal = this.horizontal;
    /** Where `y` of a horizontal axis is on screen, from the frame's left edge. */
    const across = (y: number): number => this.frame.width - this.m[0] - y;
    /** The span of `badge` along its axis, with the room it needs. */
    const extent = ({ y, left, width }: FlowBadge): [number, number] =>
      horizontal
        ? [across(y) + left, across(y) + left + width + 2]
        : [y - FLOW_BADGE_MIN_GAP / 2, y + FLOW_BADGE_MIN_GAP / 2];
    this.dimensions_dom?.each((dimension, index, nodes) => {
      const from = flows.get(dimension);
      const scale = this.yscale[dimension];
      const badges: FlowBadge[] = [];
      if (from !== undefined && scale?.kind === "categorical" && mask.length === rows.length) {
        const categories = scale.domain();
        const counts = countByCategory(
          this.categoryIndicesOf(dimension, rows, categories),
          mask,
          categories.length,
        );
        categories.forEach((category, categoryIndex) => {
          if (counts[categoryIndex] === 0) {
            return;
          }
          const y = scale(category);
          const text = COUNT_FORMAT.format(counts[categoryIndex]);
          const width = badgeWidth(text, measure);
          // Centered on its category, but kept on screen.
          const left = horizontal
            ? Math.max(2, Math.min(this.frame.width - width - 2, across(y) - width / 2)) - across(y)
            : 0;
          const badge: FlowBadge = { category, y, text, width, left, from };
          const previous = badges[badges.length - 1];
          if (previous !== undefined) {
            const [a, b] = [extent(previous), extent(badge)];
            if (a[0] < b[1] && b[0] < a[1]) {
              return;
            }
          }
          badges.push(badge);
        });
      }
      d3.select(nodes[index])
        .selectAll<SVGGElement, FlowBadge>(`.${pstyle.flowBadge}`)
        .data(badges, (badge) => badge.category)
        .join((enter) => {
          const badge = enter
            .append("g")
            .classed(pstyle.flowBadge, true)
            .attr("data-testid", "flow-badge");
          badge
            .append("rect")
            .attr("height", FLOW_BADGE_HEIGHT)
            .attr("y", -FLOW_BADGE_HEIGHT / 2)
            .attr("rx", FLOW_BADGE_HEIGHT / 2);
          badge.append("path").classed(pstyle.flowArrow, true);
          badge.append("text").classed(pstyle.flowCount, true).attr("dominant-baseline", "central");
          return badge;
        })
        .attr("data-category", (badge) => badge.category)
        .attr("data-from", (badge) => badge.from)
        .attr("transform", (badge) =>
          horizontal
            ? `translate(${STACKED_BADGE_X}, ${badge.y}) rotate(-90)`
            : `translate(${FLOW_BADGE_OFFSET}, ${badge.y})`,
        )
        .each(function (this: SVGGElement, badge) {
          const { text, width, left } = badge;
          const arrowLeft = left + FLOW_BADGE_PADDING;
          const textLeft = arrowLeft + FLOW_ARROW_WIDTH + FLOW_ARROW_GAP;
          const group = d3.select(this);
          group.select("rect").attr("x", left).attr("width", width);
          // An arrow pointing away from the brushed neighbor: the way the selection flows.
          const forward = badge.from === "left";
          const half = FLOW_ARROW_WIDTH / 2;
          const [tail, tip] = forward ? [-half, half] : [half, -half];
          const head = tip + (forward ? -3.5 : 3.5);
          group
            .select("path")
            .attr("d", `M${tail} 0H${tip}M${head} -3.5L${tip} 0L${head} 3.5`)
            // Stacked axes follow each other down the page.
            .attr(
              "transform",
              `translate(${arrowLeft + half}, 0)${horizontal ? " rotate(90)" : ""}`,
            );
          group.select("text").attr("x", textLeft).text(text);
        });
    });
  }

  /** Draws the badges again where the axes moved or were drawn anew. */
  private drawFlowBadgesAgain(): void {
    if (this.lastFlow !== null) {
      this.updateFlowBadges(this.lastFlow.brushed, this.lastFlow.mask);
    }
  }

  private textMeasures = new Map<string, (text: string) => number>();
  /** Measures text on a canvas in the plot's font, without a DOM layout. */
  private textMeasure(weight: number, pixels: number): (text: string) => number {
    const key = `${weight} ${pixels}`;
    const existing = this.textMeasures.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const context = document.createElement("canvas").getContext("2d");
    if (context === null) {
      throw new Error("Canvas 2D is not available");
    }
    const family = getComputedStyle(mounted(this.svg_ref)).fontFamily;
    context.font = `${weight} ${pixels}px ${family}`;
    const measure = (text: string) => context.measureText(text).width;
    this.textMeasures.set(key, measure);
    return measure;
  }
  /** Measures brush tag text in the tags' font. */
  private tagTextMeasure(): (text: string) => number {
    return this.textMeasure(BRUSH_TAG_FONT_WEIGHT, BRUSH_TAG_FONT_PIXELS);
  }

  /** Shifts the axes by the scroll offset; lines follow on the next draw. */
  placeAxes(): void {
    const origin = `translate(${this.m[3] - this.scrollLeft}, ${this.m[0]})`;
    // Horizontal axes are the upright picture turned a quarter clockwise, as its canvases are.
    mounted(this.svgg_ref).setAttribute(
      "transform",
      this.horizontal ? `translate(${this.frame.width}, 0) rotate(90) ${origin}` : origin,
    );
  }
  private scrollFrame: number | null = null;
  /** Scrolling counts as a gesture until this time or its settle redraw, whichever is first (see interactiveFrame). */
  private scrollingUntil = 0;
  private scrollSettle: ReturnType<typeof setTimeout> | null = null;
  /** Horizontal wheel and trackpad gestures, or shift+wheel, scroll the axes. */
  onWheel = (event: WheelEvent): void => {
    if (this.horizontal) {
      return;
    }
    const scroller = mounted(this.scroller_ref);
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0;
    if (delta === 0 || scroller.scrollWidth <= scroller.clientWidth) {
      return;
    }
    event.preventDefault();
    scroller.scrollLeft += delta;
  };
  /** How far the axes are scrolled, across them: down the page for horizontal axes. */
  private scrollOffset(): number {
    const scroller = mounted(this.scroller_ref);
    return this.horizontal ? scroller.scrollTop : scroller.scrollLeft;
  }
  onScroll = (): void => {
    const left = this.scrollOffset();
    if (left === this.scrollLeft) {
      return;
    }
    this.scrollLeft = left;
    this.placeAxes();
    this.clearHover();
    this.scrollingUntil = performance.now() + SCROLL_SETTLE_MS;
    if (this.scrollSettle !== null) {
      clearTimeout(this.scrollSettle);
    }
    // Once scrolling stops, the picture is drawn at full quality. The scroll
    // ends here, not by the clock: a timer and performance.now() need not agree.
    this.scrollSettle = setTimeout(() => {
      this.scrollSettle = null;
      this.scrollingUntil = 0;
      this.redrawLines();
    }, SCROLL_SETTLE_MS);
    if (this.scrollFrame === null) {
      this.scrollFrame = requestAnimationFrame(() => {
        this.scrollFrame = null;
        this.redrawLines();
      });
    }
  };

  compute_dimensions() {
    const { horizontal } = this;
    const layout = this.axisLayout();
    const scroller = mounted(this.scroller_ref);
    const plot = mounted(this.plot_ref);
    const spacer = mounted(this.spacer_ref);
    mounted(this.root_ref).dataset.axes = this.direction;
    const overflows = layout.contentWidth > (horizontal ? this.state.height : this.state.width);
    scroller.dataset.overflows = String(overflows);
    scroller.style.height = `${this.state.height}px`;
    spacer.style.width = horizontal ? "auto" : `${layout.contentWidth}px`;
    spacer.style.height = horizontal ? `${layout.contentWidth}px` : "auto";
    // The scrollbar, when the axes need one and it is not drawn over them, takes
    // its room from the plot.
    this.scrollbarHeight = scroller.offsetHeight - scroller.clientHeight;
    this.frame = {
      width: horizontal
        ? this.state.width - (scroller.offsetWidth - scroller.clientWidth)
        : this.state.width,
      height: this.state.height - this.scrollbarHeight,
    };
    const { width, height } = this.frame;
    plot.style.width = `${width}px`;
    plot.style.height = `${height}px`;
    plot.style.setProperty("--pplot-frame-width", `${width}px`);
    this.scrollLeft = overflows ? this.scrollOffset() : 0;
    d3.select(mounted(this.svg_ref)).attr("width", width).attr("height", height);
    this.placeAxes();
    const [across, along] = horizontal ? [height, width] : [width, height];
    this.w = Math.max(0, across - this.m[1] - this.m[3]);
    this.contentW = layout.contentWidth - this.m[1] - this.m[3];
    const previousLength = this.h;
    this.h = Math.max(0, along - this.m[0] - this.m[2]);
    this.keepBrushedValues(previousLength);
    // Scale chart and canvas height
    const div = d3.select(mounted(this.root_ref));
    div.style("height", `${this.state.height}px`);

    // Canvases hold the plot at device resolution; drawing code works in CSS pixels.
    this.pixelRatio = window.devicePixelRatio;
    div
      .selectAll("canvas")
      .filter((_, index, nodes) => nodes[index] !== this.workerCanvas)
      .attr("width", Math.round(this.w * this.pixelRatio))
      .attr("height", Math.round(this.h * this.pixelRatio));
    div
      .selectAll("canvas")
      .style("width", `${this.w}px`)
      .style("height", `${this.h}px`)
      .style("padding", `${this.m.join("px ")}px`);
    for (const context of [this.highlighted, this.foreground]) {
      context?.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, 0, 0);
    }
    if (this.foreground !== null) {
      // Resizing a canvas resets its context: the selection stays above the context rows.
      this.foreground.globalCompositeOperation = "destination-over";
    }
    this.xscale = d3
      .scalePoint<string>()
      .range([layout.first, layout.first + layout.spacing * (this.state.dimensions.length - 1)])
      .domain(this.state.dimensions);
    this.state.dimensions.forEach((d: string) => {
      this.setScaleRange(d);
    });
    this.highlightContext().lineWidth = HIGHLIGHT_WIDTH;
  }

  /** Brushes keep their values on axes whose outlier band does not stretch with them. */
  private keepBrushedValues(previousLength: number): void {
    if (previousLength === this.h) {
      return;
    }
    this.brushes.forEach((brushes, dimension) => {
      const scale = this.yscale[dimension];
      if (scale.kind === "continuous" && scale.hasOutlierBand) {
        this.brushes.set(
          dimension,
          brushes.map(({ id, ...interval }) => ({
            id,
            ...resizedInterval(interval, previousLength, this.h),
          })),
        );
      }
    });
  }

  // transition ticks for reordering, rescaling and inverting
  update_ticks(): void {
    // update axes
    d3.select(mounted(this.root_ref))
      .selectAll<SVGGElement, string>(`.${pstyle.axis}`)
      .each((dimension, i, nodes) => {
        const node = d3.select(nodes[i]);
        if (this.horizontal) {
          // Its labels are turned upright and spaced as soon as they change.
          node.call(this.get_axis(dimension));
        } else {
          // transition axis numbers
          node.transition().duration(AXIS_TRANSITION_MS).call(this.get_axis(dimension));
        }
        node.selectAll(".tick text").style("font-weight", null).style("font-size", null);
      });
    this.drawBrushes();
    if (this.horizontal) {
      this.fitTickLabels();
    } else {
      this.fitTickLabelsAfterTransition();
    }
    this.redrawLines();
  }
  /** Tick texts change when the axis transition starts; they are measured once it ended. */
  fitTickLabelsAfterTransition = _.debounce(() => {
    if (this.fitTickLabels()) {
      this.redrawLines();
    }
  }, AXIS_TRANSITION_MS + 40);

  /** Geometry of the filtered rows, rebuilt only when they change. */
  geometry(): LineGeometry {
    if (this.lineGeometry === null || this.lineGeometry.rows !== this.props.rows_filtered) {
      this.lineGeometry = new LineGeometry(this.props.rows_filtered);
    }
    return this.lineGeometry;
  }

  brushSelection(): BrushSelection {
    if (this.masks === null || this.masks.rows !== this.props.rows_filtered) {
      this.masks?.dispose();
      this.masks = new BrushSelection(this.props.rows_filtered);
      // Loaded now, from the first draw: a brush's first move would otherwise wait for them.
      this.masks.start();
      this.brushPassing = null;
      this.linkSelection();
    }
    return this.masks;
  }

  /** Per-row flags (1 = drawn) of the rows whose lines are drawn. */
  selectionMask(geometry: LineGeometry): Uint8Array {
    if (this.liveBrushMask !== null && this.liveBrushMask.rows === geometry.rows) {
      return this.liveBrushMask.mask;
    }
    const selected = this.drawnSelection ?? this.props.rows_selected;
    const memo = this.maskMemo;
    if (memo !== null && memo.geometry === geometry && memo.rows === selected) {
      return memo.mask;
    }
    const mask = new Uint8Array(geometry.rows.length);
    if (selected === geometry.rows) {
      mask.fill(1);
    } else {
      selected.forEach((row) => {
        mask[geometry.indexOf(row)] = 1;
      });
    }
    this.maskMemo = { geometry, rows: selected, mask };
    return mask;
  }

  /**
   * The theme's color for deselected lines, read from the --hip-context-line
   * token once per theme: reading computed style after a brush moved its SVG
   * recalculates styles, which a brush frame cannot afford.
   */
  private contextColorMemo: { dark: boolean; color: RGB } | null = null;
  private contextColor(): RGB {
    const memo = this.contextColorMemo;
    if (memo !== null && memo.dark === this.props.dark) return memo.color;
    const token = getComputedStyle(mounted(this.root_ref)).getPropertyValue("--hip-context-line");
    const parsed = d3.color(token.trim())?.rgb();
    if (!parsed) {
      throw new Error(`--hip-context-line is not a color: "${token}"`);
    }
    const color = { r: parsed.r, g: parsed.g, b: parsed.b };
    this.contextColorMemo = { dark: this.props.dark, color };
    return color;
  }

  /**
   * Gesture previews omit anti-aliasing; accumulation precision never
   * changes. Brush gestures with retained blocks draw full frames instead.
   */
  draftFrame(): boolean {
    return (
      this.interacting &&
      !(this.brushGesture !== null && this.brushBlocks()) &&
      this.drafts.drafting
    );
  }

  /**
   * Whether brushing sums retained blocks (see LineFocus): the render worker
   * has float targets on a GPU, and enough of the blocks fit in their memory
   * at this size. A software rasterizer would draw the first frame of every
   * gesture in full and read every layer of every pixel each frame on the CPU,
   * and a few large blocks leave about every row to draw: both slower than
   * draft frames.
   */
  private brushBlocks(): boolean {
    if (this.worker?.blockFrames !== true) return false;
    const numeric = this.props.color_binning.legend.kind === "numeric";
    const pixels =
      Math.max(1, Math.round(this.w * this.pixelRatio)) *
      Math.max(1, Math.round(this.h * this.pixelRatio));
    return blocksFit(pixels, blockLayerBytes(numeric, numeric && this.props.color_mode !== "mean"));
  }

  /** The axis of the latest brush gesture, whose blocks the render worker retains. */
  private focusDimension: string | null = null;
  /** The axis whose blocks the next frame draws ahead of a gesture (see prepareBrushFocus). */
  private preparedDimension: string | null = null;
  private brushPreparation: ReturnType<typeof setTimeout> | null = null;

  /**
   * After the pointer rests on an axis's brush band for BRUSH_PREPARE_MS,
   * readies a brush gesture on it: warms its selection column, and draws the
   * current brush selection once more from its blocks, drawing them if the
   * worker lacks them. The gesture's first move then reads neither every row
   * nor draws every line.
   */
  private prepareBrushFocus(dimension: string): void {
    this.cancelBrushPreparation();
    if (this.interactiveFrame()) return;
    this.brushPreparation = setTimeout(() => {
      this.brushPreparation = null;
      // Gestures and scrolls draw their own frames; a removed axis has nothing to brush.
      if (this.interactiveFrame() || !this.state.dimensions.includes(dimension)) return;
      this.warmBrushColumn(dimension);
      // Without a brush selection to focus, the redraw would draw every row for nothing.
      if (!this.brushBlocks() || this.liveBrushMask?.rows !== this.props.rows_filtered) return;
      const masks = this.brushSelection();
      const epoch = this.selectionEpoch;
      const actives = this.brushedDimensions();
      const selections = this.brushSelections(actives);
      void masks.select(selections, dimension, false).then((result) => {
        if (!this.currentBrushResult(masks, epoch, result)) return;
        // Shown even once a gesture began: it may carry the publication of a request it replaced.
        const prepared = !this.interactiveFrame();
        if (prepared) {
          this.focusDimension = dimension;
          this.preparedDimension = dimension;
        }
        try {
          this.showBrushSelection(masks, actives, selections, result);
        } finally {
          this.preparedDimension = null;
        }
      });
    }, BRUSH_PREPARE_MS);
  }

  /**
   * Builds `dimension`'s selection column and starts sorting it: until the
   * sorted index returns, every brush move on the axis scans every row.
   */
  private warmBrushColumn(dimension: string): void {
    const whole = brushRange(dimension, scale_pixels_range(this.yscale[dimension], [0, this.h]));
    if (whole !== null) this.brushSelection().warm(whole);
  }

  private cancelBrushPreparation(): void {
    if (this.brushPreparation !== null) clearTimeout(this.brushPreparation);
    this.brushPreparation = null;
  }

  /** The latest brushed axis and the rows the other axes' brushes pass, for brush selections. */
  private brushFocus(geometry: LineGeometry): LineFocus | null {
    const dimension = this.focusDimension;
    const passing = this.brushPassing;
    if (
      dimension === null ||
      !this.brushBlocks() ||
      passing?.dimension !== dimension ||
      this.masks?.rows !== geometry.rows ||
      this.liveBrushMask?.rows !== geometry.rows
    ) {
      return null;
    }
    const axis = this.state.dimensions.indexOf(dimension);
    if (axis === -1) return null;
    return {
      axis,
      rows: passing.rows,
      active: this.brushGesture?.dimension === dimension || this.preparedDimension === dimension,
    };
  }

  /** Whether a frame is drawn during a gesture: a brush or axis drag, or a scroll. */
  interactiveFrame(): boolean {
    return this.interacting || performance.now() < this.scrollingUntil;
  }

  /** Decided before the first frame, including machines without usable WebGL. */
  continuousMode(): boolean {
    return continuousRendering(
      this.state.renderQuality,
      this.state.slowFrames,
      this.props.rows_filtered.length,
      this.webgl?.softwareRendering ?? true,
    );
  }

  /** Measures each full-quality frame on the GPU, for the "auto" quality. */
  private frameWatch: number | null = null;
  private framePerformance = new FramePerformance();
  private readonly drafts = new DraftPolicy();

  private collectFrame(webgl: WebGLLineRenderer): boolean {
    const busy = webgl.busy;
    const finished = webgl.finishedFrame();
    if (finished !== null) this.recordFrame(finished);
    return busy;
  }

  /**
   * Polls the renderer while a frame is in flight; one loop serves every frame
   * drawn meanwhile, so frames drawn faster than they finish are still timed.
   */
  private watchFrames(webgl: WebGLLineRenderer): void {
    if (this.frameWatch !== null) {
      return;
    }
    const check = (): void => {
      this.frameWatch = null;
      // Reading `busy` records the frame in flight once it has finished.
      const busy = this.collectFrame(webgl);
      if (busy) {
        this.frameWatch = requestAnimationFrame(check);
      }
    };
    this.frameWatch = requestAnimationFrame(check);
  }

  private recordFrame(finished: FinishedFrame): void {
    if (!finished.fullQuality || !finished.drewEveryRow) return;
    this.drafts.record(finished.milliseconds);
    // Only automatic quality on a software rasterizer switches pictures on slow frames.
    if (this.state.renderQuality !== "auto" || !(this.webgl?.softwareRendering ?? true)) return;
    if (this.framePerformance.recordFullFrame(finished.milliseconds)) {
      this.setState({ slowFrames: this.framePerformance.slow });
    }
  }

  /** Whether the renderer drawing this mode's lines has a frame in flight. */
  get linesBusy(): boolean {
    const worker = this.worker;
    const onWorker = worker !== null && (this.continuousMode() || worker.presents !== false);
    return Boolean((onWorker && worker.busy) || this.webgl?.busy);
  }

  private lineCanvases() {
    return d3.selectAll(
      [mounted(this.foreground_ref), this.workerCanvas].filter((canvas) => canvas !== null),
    );
  }

  private showDirectLines(): void {
    if (this.workerCanvas !== null) this.workerCanvas.style.visibility = "hidden";
    mounted(this.foreground_ref).style.visibility = "visible";
  }

  private showWorkerLines(): void {
    if (this.workerCanvas === null) throw new Error("Worker lines need the worker's canvas");
    this.workerCanvas.style.visibility = "visible";
    mounted(this.foreground_ref).style.visibility = "hidden";
  }

  /** The render worker, created on first use; null where no worker can draw on a canvas. */
  private lineWorker(): RenderWorker | null {
    if (
      this.workerFailed ||
      this.workerCanvas === null ||
      typeof Worker === "undefined" ||
      typeof OffscreenCanvas === "undefined" ||
      typeof HTMLCanvasElement.prototype.transferControlToOffscreen !== "function"
    )
      return null;
    this.worker ??= new RenderWorker(
      this.workerCanvas,
      (frame) => this.showWorkerFrame(frame),
      () => {
        // The worker failed, or cannot draw on its canvas: the page draws instead, after this call returns.
        if (this.worker?.failed) {
          this.worker = null;
          this.workerFailed = true;
        }
        queueMicrotask(() => this.redrawLines());
      },
    );
    this.linkSelection();
    return this.worker;
  }

  /**
   * Gives the brush worker a channel to the render worker, which then holds
   * every brush selection: frames name it instead of carrying it.
   */
  private linkSelection(): void {
    const { masks, worker } = this;
    if (masks === null || worker === null || typeof MessageChannel === "undefined") return;
    if (this.linkedSelection?.masks === masks && this.linkedSelection.worker === worker) return;
    const channel = new MessageChannel();
    const link = ++this.links;
    masks.attachRender(channel.port1, link);
    worker.attachBrush(channel.port2, link);
    this.linkedSelection = { masks, worker, link };
  }

  /** Whether the render worker draws this mode's lines (see redrawLines), starting it if needed. */
  private linesOnWorker(): boolean {
    const worker = this.lineWorker();
    return worker !== null && (this.continuousMode() || worker.presents !== false);
  }

  private showWorkerFrame(frame: WorkerFrame): void {
    if (frame.mode === "continuous") {
      if (!this.continuousMode()) return;
      this.continuousFrame += 1;
      this.continuousMetrics = frame.continuous;
      if (frame.pixels !== null && frame.continuous !== null) {
        this.presentContinuous({ ...frame.continuous, pixels: frame.pixels });
        return;
      }
    } else if (frame.finished !== null) {
      this.recordFrame(frame.finished);
    }
    this.showWorkerLines();
  }

  /** Shows a continuous image on the page's canvas. */
  private presentContinuous(image: ContinuousImage): void {
    if (this.webgl !== null) {
      this.webgl.present(image, { width: this.w, height: this.h, pixelRatio: this.pixelRatio });
      this.watchFrames(this.webgl);
    } else if (this.foreground !== null) {
      const source = document.createElement("canvas");
      source.width = image.width;
      source.height = image.height;
      const context = source.getContext("2d");
      if (context === null) {
        throw new Error("No density image context");
      }
      context.putImageData(
        new ImageData(new Uint8ClampedArray(image.pixels), image.width, image.height),
        0,
        0,
      );
      this.foreground.clearRect(0, 0, this.w, this.h);
      this.foreground.drawImage(source, 0, 0, this.w, this.h);
    }
    this.showDirectLines();
  }

  /** Posts the current lines to the render worker, which draws the newest it holds. */
  private drawOnWorker(worker: RenderWorker, continuous: boolean): void {
    const geometry = this.geometry();
    const mask = this.selectionMask(geometry);
    const colors = this.lineColors(geometry);
    const frame = this.lineFrame(geometry, mask);
    // The worker holds the brush worker's selections: a frame names the one it draws.
    const live = this.liveBrushMask;
    const linked = this.linkedSelection;
    const selection =
      live?.mask === mask &&
      live.version !== null &&
      linked?.worker === worker &&
      linked.link === live.version.link
        ? live.version
        : mask;
    if (continuous) {
      worker.drawContinuous({ ...frame, draft: this.interacting }, colors, selection);
      return;
    }
    worker.drawExact(
      frame,
      colors,
      selection,
      geometry.order,
      () => geometry.colorOrder(colors.bins, colors.colorMapBins, frame.colorMode),
      this.brushFocus(geometry),
    );
  }

  /** Curves between axes unless the user chose straight lines. */
  curvedLines(): boolean {
    return this.state.lineShape === "curved";
  }

  private lineFrame(geometry: LineGeometry, mask: Uint8Array): LineFrame {
    let selectedCount = 0;
    if (this.liveBrushMask?.mask === mask) {
      selectedCount = this.liveBrushMask.count;
    } else {
      for (let i = 0; i < mask.length; ++i) {
        selectedCount += mask[i];
      }
    }
    return {
      axes: this.state.dimensions.map((dimension) => ({
        x: this.position(dimension) - this.scrollLeft,
        pixels: geometry.pixels(
          dimension,
          this.yscale[dimension],
          this.props.params_def[dimension].numeric,
        ),
      })),
      width: this.w,
      height: this.h,
      lineWidth: LINE_WIDTH,
      pixelRatio: this.pixelRatio,
      curved: this.curvedLines(),
      draft: this.draftFrame(),
      transient: this.interactiveFrame(),
      resolution: 1,
      drawnRows: geometry.rows.length,
      selectedCount,
      contextCount: mask.length - selectedCount,
      contextColor: this.contextColor(),
      contextAlpha: this.props.dark ? CONTEXT_ALPHA_DARK : CONTEXT_ALPHA_LIGHT,
      colorMode: this.props.color_mode,
    };
  }

  /** Draws every original row on the page's renderer, where no render worker draws them. */
  private drawWithWebGL(webgl: WebGLLineRenderer): void {
    this.collectFrame(webgl);
    const geometry = this.geometry();
    const mask = this.selectionMask(geometry);
    const colors = this.lineColors(geometry);
    const frame = this.lineFrame(geometry, mask);
    this.showDirectLines();
    webgl.setRows(geometry.rows.length, geometry.order);
    webgl.setDrawOrder(
      webgl.densityRendering
        ? geometry.order
        : geometry.colorOrder(colors.bins, colors.colorMapBins, this.props.color_mode),
    );
    webgl.setColors(colors);
    webgl.setSelection(mask);
    webgl.draw(frame);
    this.watchFrames(webgl);
  }

  /** Continuous density on the page, where no render worker draws it. */
  private drawContinuous(): void {
    this.continuous ??= new ContinuousRenderer((image) => {
      if (!this.continuousMode()) {
        return;
      }
      this.continuousFrame += 1;
      const { pixels: _, ...metrics } = image;
      this.continuousMetrics = metrics;
      this.presentContinuous(image);
    });
    const geometry = this.geometry();
    const mask = this.selectionMask(geometry);
    // Pixel integration cost follows occupied bins, not the exact renderer's row threshold.
    this.continuous.draw(
      { ...this.lineFrame(geometry, mask), draft: this.interacting },
      this.lineColors(geometry),
      mask,
    );
  }

  /** Every row's color bin, and how many bins sample a numeric color map (see LineColors). */
  lineColors(geometry: LineGeometry): LineColors {
    const binning = this.props.color_binning;
    return {
      bins: geometry.colorBins(binning, this.props.colorby),
      palette: binning.palette,
      colorMapBins: binning.legend.kind === "numeric" ? binning.missingBin : 0,
    };
  }

  cancelDrawing(): void {
    if (this.drawingFrame !== null) {
      cancelAnimationFrame(this.drawingFrame);
      this.drawingFrame = null;
    }
    this.cancelIdleRedraw();
  }

  /** The animation frame that checks whether rendering is idle for a deferred redraw. */
  private idleRedraw: number | null = null;

  /** Waits for presentation and active drafts, not refinement during a new gesture. */
  private redrawWhenGpuIdle(): void {
    if (this.idleRedraw !== null) {
      return;
    }
    const check = (): void => {
      this.idleRedraw = null;
      if (
        this.linesBusy ||
        (this.continuous?.busy && !(this.interacting && this.continuous.refining))
      ) {
        this.idleRedraw = requestAnimationFrame(check);
        return;
      }
      this.redrawLines();
    };
    this.idleRedraw = requestAnimationFrame(check);
  }

  private cancelIdleRedraw(): void {
    if (this.idleRedraw !== null) {
      cancelAnimationFrame(this.idleRedraw);
      this.idleRedraw = null;
    }
  }

  /**
   * Draws polylines progressively within a frame-time budget. Canvas rasterizes
   * after the script yields, so the budget is enforced on measured frame
   * intervals: the number of lines per frame grows while frames stay under
   * budget and shrinks when they overrun. Everything is drawn in one pass when
   * it fits. A newer draw (higher `count`) supersedes this one.
   *
   * Rows are drawn in an order shuffled once per dataset, so no color ends up
   * systematically on top, and each frame strokes one path per color bin.
   * Pixels and color bins come from the cached LineGeometry.
   */
  /** Redraws the selected lines (all filtered rows before any selection exists). */
  redrawLines(): void {
    // Hidden and undersized layouts have no drawable surface; a later relayout resumes rendering.
    if (this.w <= 0 || this.h <= 0) return;
    if (this.webgl === null && this.foreground === null) {
      return;
    }
    const continuous = this.continuousMode();
    // The render worker draws the newest state it holds: nothing here waits for it.
    const worker = this.lineWorker();
    if (worker !== null && (continuous || worker.presents !== false)) {
      this.drawGeneration += 1;
      this.cancelDrawing();
      this.continuous?.dispose();
      this.continuous = null;
      this.drawOnWorker(worker, continuous);
      return;
    }
    if (continuous) {
      // Pace active drafts, but let a new gesture interrupt full-width refinement.
      if (
        this.interactiveFrame() &&
        ((this.continuous?.busy && !(this.interacting && this.continuous.refining)) ||
          this.linesBusy)
      ) {
        this.redrawWhenGpuIdle();
        return;
      }
      this.drawGeneration += 1;
      this.cancelDrawing();
      this.drawContinuous();
      return;
    }
    this.continuous?.dispose();
    this.continuous = null;
    if (this.webgl !== null) {
      // During a drag, a frame waits for the GPU to finish the last one, so a
      // slow GPU drops frames instead of queueing them behind the pointer.
      if (this.interactiveFrame() && this.linesBusy) {
        this.redrawWhenGpuIdle();
        return;
      }
      this.cancelIdleRedraw();
      this.drawWithWebGL(this.webgl);
      return;
    }
    if (this.foreground === null) {
      return;
    }
    this.drawGeneration += 1;
    this.paths(
      this.drawnSelection ?? this.props.rows_selected,
      this.foreground,
      this.drawGeneration,
    );
  }

  paths(selected: ReadonlyArray<Datapoint>, ctx: CanvasRenderingContext2D, count: number): void {
    const opacity = Math.min(2 / selected.length ** 0.3, 1);
    const geometry = this.geometry();
    const colors = this.lineColors(geometry);
    const colorOrder = geometry.colorOrder(colors.bins, colors.colorMapBins, this.props.color_mode);
    // Drawn "destination-over" (see below): the rows to show on top come first.
    const order = colorOrder === geometry.order ? colorOrder : colorOrder.slice().reverse();
    let selectedRows = order;
    let contextRows = new Uint32Array(0);
    if (selected !== geometry.rows) {
      const isSelected = new Uint8Array(geometry.rows.length);
      selected.forEach((row) => {
        isSelected[geometry.indexOf(row)] = 1;
      });
      selectedRows = order.filter((row) => isSelected[row] === 1);
      contextRows = geometry.order.filter((row) => isSelected[row] === 0);
    }
    // Composited "destination-over": the selection is drawn first and stays on top.
    const rows = new Uint32Array(selectedRows.length + contextRows.length);
    rows.set(selectedRows);
    rows.set(contextRows, selectedRows.length);
    const selectedCount = selectedRows.length;
    const { r, g, b } = this.contextColor();
    const contextAlpha =
      (this.props.dark ? CONTEXT_ALPHA_DARK : CONTEXT_ALPHA_LIGHT) *
      Math.min(1 / Math.max(1, contextRows.length) ** 0.3, 1);
    const contextCss = `rgba(${r}, ${g}, ${b}, ${contextAlpha})`;
    const n = rows.length;
    const curved = this.curvedLines();
    const binning = this.props.color_binning;
    const bins = geometry.colorBins(binning, this.props.colorby);
    const axes = this.state.dimensions.map((dimension) => ({
      x: this.xPosition(dimension) - this.scrollLeft,
      pixels: geometry.pixels(
        dimension,
        this.yscale[dimension],
        this.props.params_def[dimension].numeric,
      ),
    }));
    let i = 0;
    let previousFrame: number | null = null;
    let drawnLastFrame = 0;

    this.cancelDrawing();
    ctx.clearRect(0, 0, this.w + 1, this.h + 1);

    const drawFrame = (now: number): void => {
      this.drawingFrame = null;
      if (count < this.drawGeneration) {
        return;
      }
      if (previousFrame !== null && drawnLastFrame > 0) {
        const measured = (now - previousFrame) / drawnLastFrame;
        this.msPerLine = (this.msPerLine + measured) / 2;
      }
      previousFrame = now;
      const linesPerFrame = Math.min(
        MAX_LINES_PER_FRAME,
        Math.max(MIN_LINES_PER_FRAME, Math.round(FRAME_BUDGET_MS / this.msPerLine)),
      );
      const end = Math.min(i + linesPerFrame, n);
      drawnLastFrame = end - i;
      const rowsByBin = new Map<number, number[]>();
      for (; i < end; ++i) {
        const row = rows[i];
        const bin = i < selectedCount ? bins[row] : CONTEXT_BIN;
        const binRows = rowsByBin.get(bin);
        if (binRows === undefined) {
          rowsByBin.set(bin, [row]);
        } else {
          binRows.push(row);
        }
      }
      rowsByBin.forEach((binRows, bin) => {
        ctx.strokeStyle = bin === CONTEXT_BIN ? contextCss : binning.css(bin, opacity);
        ctx.beginPath();
        binRows.forEach((row) => {
          traceRow(ctx, axes, row, curved);
        });
        ctx.stroke();
      });
      if (i < n) {
        this.drawingFrame = requestAnimationFrame(drawFrame);
      }
    };
    drawFrame(performance.now());
  }

  brush_clear_all(): void {
    this.brushes.clear();
    this.commitBrushes();
  }

  remove_axis(d: string): void {
    const pd = this.props.params_def[d];
    if (pd !== undefined) {
      this.setState((prevState) => {
        const newHide = new Set(prevState.hide);
        newHide.add(d);
        return {
          hide: newHide,
        };
      });
    }
    this.setState((ps) => ({
      dimensions: _.difference(ps.dimensions, [d]),
    }));
  }

  can_restore_axis(d: string): boolean {
    const pd = this.props.params_def_unfiltered[d];
    return pd !== undefined && this.state.dimensions.indexOf(d) === -1 && !this.forceHideColumn(pd);
  }
  restore_axis(d: string): void {
    // Already displayed or not hidden
    if (!this.can_restore_axis(d)) {
      return;
    }
    this.setState((prevState) => {
      const newHide = new Set(prevState.hide);
      newHide.delete(d);
      return {
        hide: newHide,
        dimensions: prevState.dimensions.concat([d]),
      };
    });
  }
  /** Every column that can be an axis, in the order of the experiment's columns. */
  pickableColumns(): PickableColumn[] {
    return Object.keys(this.props.params_def_unfiltered)
      .filter((name) => !this.forceHideColumn(this.props.params_def_unfiltered[name]))
      .map((name) => {
        const pd = this.props.params_def_unfiltered[name];
        return { name, label: labelTextFromHtml(pd.label_html, pd.name) };
      });
  }
  /**
   * Shows columns as axes (appended at the right) or hides them. A column
   * whose axis cannot be built is refused with a toast, and nothing changes.
   */
  setColumnsShown(names: ReadonlyArray<string>, shown: boolean): void {
    if (shown) {
      for (const name of names) {
        const refusal = this.axisRefusal(name);
        if (refusal !== null) {
          this.props.notify(
            `Could not show "${name}": ${refusal}. The columns were left as they were.`,
          );
          return;
        }
      }
    }
    this.setState((prevState) => {
      const hide = new Set(prevState.hide);
      if (!shown) {
        for (const name of names) {
          hide.add(name);
        }
        return { hide, dimensions: _.difference(prevState.dimensions, names) };
      }
      const added = names.filter(
        (name) =>
          !prevState.dimensions.includes(name) &&
          !this.forceHideColumn(this.props.params_def_unfiltered[name]),
      );
      for (const name of added) {
        hide.delete(name);
      }
      return { hide, dimensions: prevState.dimensions.concat(added) };
    });
  }
  /** Why `name` cannot be drawn as an axis, or null when it can. */
  private axisRefusal(name: string): string | null {
    try {
      return this.createScale(name) === null ? "the column is not in the experiment" : null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  can_hide_axis(d: string): boolean {
    return this.state.dimensions.indexOf(d) !== -1;
  }
  path(d: Datapoint, ctx: CanvasRenderingContext2D, color?: string): void {
    if (color) ctx.strokeStyle = color;
    ctx.beginPath();
    this.tracePath(d, ctx);
    ctx.stroke();
  }

  /**
   * Adds a row's polyline to the current path: Bezier segments between axes, a
   * short horizontal stub at each end, and a break around missing values.
   */
  tracePath(d: Datapoint, ctx: CanvasRenderingContext2D): void {
    const points = this.state.dimensions.map((dimension): LinePoint => {
      const value = d[dimension];
      const missing =
        value === undefined ||
        ((value === "inf" || value === "-inf") && this.props.params_def[dimension].numeric);
      return {
        x: this.xPosition(dimension) - this.scrollLeft,
        y: missing ? Number.NaN : this.yscale[dimension](value),
      };
    });
    traceLine(ctx, points, this.curvedLines());
  }
}
