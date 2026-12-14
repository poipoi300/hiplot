/** Node drives Playwright here: Bun's browser pipe is not supported on Windows. */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Page } from "@playwright/test";
import type { HiPlot } from "../src/component";
import type { HiPlotRenderOptions } from "../src/hiplot_web";
import type { RenderReply } from "../src/parallel/render_types";
import type { LineFrame, WebGLLineRenderer } from "../src/parallel/webgl";
import type { HiPlotExperiment } from "../src/types";
import { createBenchmarkAbort, withDeadline } from "./deadline";
import { type ParallelBenchmarkConfig, parallelExperiment, quantile } from "./parallel_data";

interface Sample {
  stage: string;
  milliseconds: number;
}
interface ProbeRenderer extends Pick<WebGLLineRenderer, "draw" | "setSelection" | "busy"> {
  gl: WebGL2RenderingContext;
  slotsFor: (columns: readonly Float32Array[]) => number[];
  present: (...args: Parameters<WebGLLineRenderer["present"]>) => void;
}
/** The render worker's client (see RenderWorker), with the private members the probe wraps. */
interface WorkerProbe {
  busy: boolean;
  drawExact: (frame: LineFrame, ...args: unknown[]) => void;
  drawContinuous: (frame: LineFrame, ...args: unknown[]) => void;
  dispatchPending: () => void;
  postedId: number;
  onFrame: (frame: Extract<RenderReply, { kind: "frame" }>) => void;
}
interface ContinuousProbe {
  worker: WorkerProbe | null;
  continuous: {
    busy: boolean;
    draw: (...args: unknown[]) => void;
  } | null;
  continuousFrame: number;
  continuousMetrics: { milliseconds: number; countMs: number; rasterMs: number } | null;
  continuousMode: () => boolean;
}
type ProbePlot = Pick<NonNullable<ReturnType<HiPlot["parallelPlot"]>>, "state" | "h"> & {
  startBrushGesture: (event: { sourceEvent: { target: Element }; y: number }, axis: string) => void;
  continueBrushGesture: (y: number) => void;
  endBrushGesture: () => void;
};
interface ProbeWindow {
  hiplot: { render: (element: HTMLElement, options: HiPlotRenderOptions) => HiPlot };
  __parallelData: (config: ParallelBenchmarkConfig) => HiPlotExperiment;
  __parallelProbe: {
    instance: HiPlot;
    samples: Sample[];
    pending: number;
    draws: number;
    loadStart: number;
    generateMs: number;
    brushInputAt: number | null;
    lastFrame: LineFrame | null;
    axisGesture?: { x: number; y: number; span: number; dimension: string };
  };
}

export const SWIFTSHADER_FLAGS = [
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--ignore-gpu-blocklist",
  "--enable-gpu-rasterization",
];

/** Public render API, seeded column-major payload, and only the parallel display. */
export async function loadParallelBenchmark(
  page: Page,
  config: ParallelBenchmarkConfig,
  quality: "full" | "low" | "auto" = "full",
  onStage: (stage: string) => void = () => {},
): Promise<{
  generateMs: number;
  firstFrameMs: number;
  renderer: string;
  renderMode: "continuous" | "exact";
}> {
  onStage("navigation and bundle setup");
  await page.route("http://hiplot.benchmark/**", (route) =>
    route.fulfill({ contentType: "text/html", body: '<div id="plot"></div>' }),
  );
  await page.goto(
    `http://hiplot.benchmark/?hip.PARALLEL_PLOT.renderQuality=${encodeURIComponent(JSON.stringify(quality))}`,
  );
  await page.addScriptTag({ path: path.resolve("hiplot/static/built/hiplot.bundle.js") });
  await page.addScriptTag({ content: `window.__parallelData = ${parallelExperiment.toString()};` });
  onStage("payload generation and render setup");
  await page.evaluate((config) => {
    const win = window as unknown as ProbeWindow;
    const start = performance.now();
    const experiment = win.__parallelData(config);
    const generateMs = performance.now() - start;
    const element = document.getElementById("plot");
    if (element === null) {
      throw new Error("Benchmark mount point is missing");
    }
    let shuffleSeed = (config.seed ^ 0x9e3779b9) >>> 0;
    Math.random = () => {
      shuffleSeed = (Math.imul(shuffleSeed, 1664525) + 1013904223) >>> 0;
      return shuffleSeed / 4294967296;
    };
    const loadStart = performance.now();
    const instance = win.hiplot.render(element, {
      experiment,
      dataProviderName: "none",
      dark: false,
    });
    win.__parallelProbe = {
      instance,
      samples: [],
      pending: 0,
      draws: 0,
      generateMs,
      loadStart,
      brushInputAt: null,
      lastFrame: null,
    };
  }, config);
  onStage("loading/inference and first completed image");
  await page.waitForFunction(
    () => {
      const failure = document.querySelector(".alert-danger");
      if (failure !== null) {
        throw new Error(failure.textContent ?? "Parallel display failed");
      }
      const pp = (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot();
      if (pp?.webgl === null || pp?.webgl === undefined) {
        return false;
      }
      const continuous = pp as unknown as ContinuousProbe;
      return (
        !pp.linesBusy &&
        !continuous.worker?.busy &&
        (!continuous.continuousMode() ||
          (continuous.continuousFrame > 0 && !continuous.continuous?.busy))
      );
    },
    undefined,
    { timeout: 240_000, polling: 10 },
  );
  return page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__parallelProbe;
    const gl = document.createElement("canvas").getContext("webgl2");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const pp = probe.instance.parallelPlot() as unknown as ContinuousProbe;
    return {
      generateMs: probe.generateMs,
      firstFrameMs: performance.now() - probe.loadStart,
      renderer: gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "unavailable",
      renderMode: pp.continuousMode() ? ("continuous" as const) : ("exact" as const),
    };
  });
}

/** Outside-bundle wrappers; production builds contain no benchmark branches. */
export async function instrumentParallelBenchmark(page: Page): Promise<void> {
  await page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__parallelProbe;
    const pp = probe.instance.parallelPlot();
    if (pp?.webgl === null || pp?.webgl === undefined) {
      throw new Error("Benchmark requires WebGL2");
    }
    const timed =
      <Args extends unknown[], Result>(
        stage: string,
        fn: (...args: Args) => Result,
      ): ((...args: Args) => Result) =>
      (...args) => {
        const start = performance.now();
        const result = fn(...args);
        probe.samples.push({ stage, milliseconds: performance.now() - start });
        return result;
      };
    if (pp.pplot === null) {
      throw new Error("No brush driver");
    }
    const gestures = pp as unknown as ProbePlot;
    const startBrush = gestures.startBrushGesture.bind(gestures);
    gestures.startBrushGesture = (event, axis) => {
      probe.brushInputAt = performance.now();
      startBrush(event, axis);
    };
    const continueBrush = gestures.continueBrushGesture.bind(gestures);
    gestures.continueBrushGesture = (y) => {
      probe.brushInputAt = performance.now();
      continueBrush(y);
    };
    const endBrush = gestures.endBrushGesture.bind(gestures);
    gestures.endBrushGesture = () => {
      probe.brushInputAt = null;
      endBrush();
    };
    const brush = timed("brushCpu", pp.pplot.brush.bind(pp.pplot));
    pp.pplot.brush = (...args) => {
      if (probe.brushInputAt !== null)
        probe.samples.push({
          stage: "brushQueue",
          milliseconds: performance.now() - probe.brushInputAt,
        });
      return brush(...args);
    };
    const masks = pp.brushSelection();
    masks.select = timed("filter", masks.select.bind(masks));
    masks.selectedRows = timed("materialize", masks.selectedRows.bind(masks));
    pp.selectionMask = timed("selectionMask", pp.selectionMask.bind(pp));
    const geometry = pp.geometry();
    geometry.pixels = timed("geometry", geometry.pixels.bind(geometry));
    geometry.colorBins = timed("colors", geometry.colorBins.bind(geometry));
    const renderer = pp.webgl as unknown as ProbeRenderer;
    renderer.setSelection = timed("selectionUpload", renderer.setSelection.bind(renderer));
    renderer.slotsFor = timed("geometryUpload", renderer.slotsFor.bind(renderer));
    const fenceFrame = (
      submittedAt: number,
      requestedAt = submittedAt,
      inputAt = probe.brushInputAt,
    ): void => {
      const gl = renderer.gl;
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (fence === null) {
        throw new Error("Could not fence benchmark frame");
      }
      gl.flush();
      probe.pending += 1;
      const poll = (): void => {
        if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) {
          setTimeout(poll, 0);
          return;
        }
        gl.deleteSync(fence);
        probe.pending -= 1;
        const finishedAt = performance.now();
        probe.samples.push(
          { stage: "fence", milliseconds: finishedAt - submittedAt },
          { stage: "completedFrame", milliseconds: finishedAt - requestedAt },
        );
        if (inputAt !== null)
          probe.samples.push({ stage: "inputToVisible", milliseconds: finishedAt - inputAt });
      };
      setTimeout(poll, 0);
    };
    const draw = renderer.draw.bind(renderer);
    renderer.draw = (frame) => {
      probe.lastFrame = frame;
      probe.draws += 1;
      const start = performance.now();
      draw(frame);
      probe.samples.push({ stage: "submit", milliseconds: performance.now() - start });
      fenceFrame(start);
    };
    const continuous = pp as unknown as ContinuousProbe;
    /**
     * Frames the render worker drew, timed from the draw call of the request
     * each drew, the latest when it started, to its reply and to the second
     * display frame after it: the worker shows a frame on its own canvas.
     */
    const instrumentWorker = (worker: WorkerProbe): void => {
      let latest: { at: number; inputAt: number | null } | null = null;
      const requests = new Map<number, { at: number; inputAt: number | null }>();
      for (const method of ["drawExact", "drawContinuous"] as const) {
        const draw = worker[method].bind(worker);
        worker[method] = (frame, ...args) => {
          const at = performance.now();
          latest = { at, inputAt: probe.brushInputAt };
          probe.lastFrame = frame;
          draw(frame, ...args);
          probe.samples.push({ stage: "submit", milliseconds: performance.now() - at });
        };
      }
      const dispatch = worker.dispatchPending.bind(worker);
      worker.dispatchPending = () => {
        const before = worker.postedId;
        dispatch();
        if (worker.postedId !== before && latest !== null) requests.set(worker.postedId, latest);
      };
      const publish = worker.onFrame;
      worker.onFrame = (frame) => {
        const request = requests.get(frame.id);
        for (const id of requests.keys()) if (id <= frame.id) requests.delete(id);
        if (frame.finished !== null)
          probe.samples.push({ stage: "fence", milliseconds: frame.finished.milliseconds });
        if (frame.continuous !== null)
          probe.samples.push(
            { stage: "worker", milliseconds: frame.continuous.milliseconds },
            { stage: "histogram", milliseconds: frame.continuous.countMs },
            { stage: "raster", milliseconds: frame.continuous.rasterMs },
          );
        publish(frame);
        if (request === undefined) throw new Error(`No request for worker frame ${frame.id}`);
        const { at, inputAt } = request;
        if (inputAt !== null)
          probe.samples.push({ stage: "inputToImage", milliseconds: performance.now() - inputAt });
        probe.draws++;
        probe.pending++;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const now = performance.now();
            probe.pending--;
            probe.samples.push({ stage: "completedFrame", milliseconds: now - at });
            if (inputAt !== null)
              probe.samples.push({ stage: "inputToVisible", milliseconds: now - inputAt });
          }),
        );
      };
    };
    if (continuous.worker !== null) instrumentWorker(continuous.worker);
    const host = pp as unknown as { drawContinuous: () => void };
    if (continuous.continuous !== null) {
      let requestedAt = performance.now();
      let requestedInputAt: number | null = null;
      const request = host.drawContinuous.bind(host);
      host.drawContinuous = () => {
        requestedAt = performance.now();
        requestedInputAt = probe.brushInputAt;
        if (requestedInputAt !== null)
          probe.samples.push({
            stage: "inputToRequest",
            milliseconds: requestedAt - requestedInputAt,
          });
        request();
        probe.samples.push({
          stage: "continuousSubmit",
          milliseconds: performance.now() - requestedAt,
        });
      };
      const present = renderer.present.bind(renderer);
      renderer.present = (image, frame) => {
        const start = performance.now();
        const metrics = continuous.continuousMetrics;
        if (metrics === null) {
          throw new Error("Continuous presentation has no worker metrics");
        }
        probe.samples.push(
          { stage: "worker", milliseconds: metrics.milliseconds },
          { stage: "histogram", milliseconds: metrics.countMs },
          { stage: "raster", milliseconds: metrics.rasterMs },
          { stage: "workerLatency", milliseconds: start - requestedAt },
        );
        probe.draws += 1;
        present(image, frame);
        probe.samples.push({ stage: "submit", milliseconds: performance.now() - start });
        fenceFrame(start, requestedAt, requestedInputAt);
      };
    }
  });
}

async function settle(page: Page): Promise<void> {
  const ready = (): boolean => {
    const probe = (window as unknown as ProbeWindow).__parallelProbe;
    const pp = probe.instance.parallelPlot();
    if (pp?.webgl === null || pp?.webgl === undefined) {
      return false;
    }
    const continuous = pp as unknown as ContinuousProbe;
    const callbacks = pp as unknown as {
      scrollSettle: unknown;
      scrollFrame: number | null;
      brushMoveFrame: number | null;
      idleRedraw: number | null;
    };
    return (
      probe.pending === 0 &&
      !pp.webgl.busy &&
      !continuous.worker?.busy &&
      !continuous.continuous?.busy &&
      (!continuous.continuousMode() || continuous.continuousFrame > 0) &&
      callbacks.scrollSettle === null &&
      callbacks.scrollFrame === null &&
      callbacks.brushMoveFrame === null &&
      callbacks.idleRedraw === null
    );
  };
  await page.waitForFunction(ready, undefined, { timeout: 240_000, polling: 10 });
  // Queued React/brush/scroll callbacks can submit another asynchronous worker job.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await page.waitForFunction(ready, undefined, { timeout: 240_000, polling: 10 });
}

async function takeSamples(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__parallelProbe;
    return probe.samples.splice(0);
  });
}

export async function measureParallelBenchmark(page: Page, steps: number) {
  // Complete any execution migration before instrumenting retained renderer instances.
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot()?.redrawLines();
  });
  await settle(page);
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot()?.redrawLines();
  });
  await settle(page);
  await instrumentParallelBenchmark(page);
  // A warmed, full-quality redraw before gestures; also captures the exact frame.
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot()?.redrawLines();
  });
  await settle(page);
  const full = await takeSamples(page);
  // Style changes force real full-width evaluation; an unchanged redraw can be cache-only.
  const shape = await page.evaluate(() => {
    const pp = (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot();
    if (pp === null) throw new Error("No benchmark plot");
    return { selected: pp.state.lineShape, curved: pp.curvedLines() };
  });
  for (const name of [
    shape.curved ? "Straight" : "Curved",
    { straight: "Straight", curved: "Curved" }[shape.selected],
  ]) {
    await page
      .getByRole("group", { name: "Line shape" })
      .getByRole("button", { name, exact: true })
      .click();
    await settle(page);
  }
  const recompute = await takeSamples(page);
  await page.evaluate(() => {
    const pp = (
      window as unknown as ProbeWindow
    ).__parallelProbe.instance.parallelPlot() as unknown as ProbePlot;
    const dimension = pp.state.dimensions[1];
    const target = Array.from(document.querySelectorAll<SVGGElement>("g.dimension"))
      .find((node) => (node as SVGGElement & { __data__: string }).__data__ === dimension)
      ?.querySelector(".overlay");
    if (!target) {
      throw new Error("No benchmark brush overlay");
    }
    pp.startBrushGesture({ sourceEvent: { target }, y: pp.h * 0.2 }, dimension);
  });
  for (let step = 0; step < steps; ++step) {
    await page.evaluate(
      ({ step, steps }) => {
        const pp = (
          window as unknown as ProbeWindow
        ).__parallelProbe.instance.parallelPlot() as unknown as ProbePlot;
        pp.continueBrushGesture(pp.h * (0.35 + (0.3 * step) / Math.max(1, steps - 1)));
      },
      { step, steps },
    );
    await settle(page);
  }
  const brush = await takeSamples(page);
  await page.evaluate(() => {
    const pp = (
      window as unknown as ProbeWindow
    ).__parallelProbe.instance.parallelPlot() as unknown as ProbePlot;
    pp.endBrushGesture();
  });
  await settle(page);
  const release = await takeSamples(page);
  const drag = await measureBrushDrag(page, "move");
  const dragEdge = await measureBrushDrag(page, "top");
  const drag60 = await measureBrushDrag(page, "move", 60);
  const dragEdge60 = await measureBrushDrag(page, "top", 60);
  // The real d3 handlers move the SVG and reorder axes when neighbors cross.
  await page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__parallelProbe;
    const pp = probe.instance.parallelPlot();
    if (!pp) {
      throw new Error("No benchmark plot");
    }
    const dimension = pp.state.dimensions[1];
    const label = document.querySelector(`[data-dimension="${dimension}"].pplot-label`);
    if (!label) {
      throw new Error("No benchmark axis label");
    }
    const box = label.getBoundingClientRect();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    probe.axisGesture = {
      x,
      y,
      dimension,
      span: pp.xPosition(pp.state.dimensions[2]) - pp.xPosition(dimension),
    };
    label.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        view: window,
        clientX: x,
        clientY: y,
        buttons: 1,
      }),
    );
  });
  await settle(page);
  for (let step = 0; step < steps; ++step) {
    await page.evaluate((step) => {
      const probe = (window as unknown as ProbeWindow).__parallelProbe;
      const gesture = probe.axisGesture;
      if (!gesture) {
        throw new Error("Axis gesture did not start");
      }
      const start = performance.now();
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          view: window,
          buttons: 1,
          clientX: gesture.x + (step % 2 === 0 ? 1.2 * gesture.span : 0),
          clientY: gesture.y,
        }),
      );
      probe.samples.push({ stage: "axisDispatch", milliseconds: performance.now() - start });
    }, step);
    await settle(page);
  }
  const axis = await takeSamples(page);
  if (!axis.some((sample) => sample.stage === "completedFrame")) {
    throw new Error("Axis benchmark did not redraw lines");
  }
  await page.evaluate(() => {
    const gesture = (window as unknown as ProbeWindow).__parallelProbe.axisGesture;
    window.dispatchEvent(
      new MouseEvent("mouseup", {
        bubbles: true,
        view: window,
        clientX: gesture?.x,
        clientY: gesture?.y,
      }),
    );
  });
  await settle(page);
  // Narrow the viewport for scrolling so even eight-value integer axes overflow.
  // A plot this narrow stacks its axes unless told not to.
  await page.evaluate(() => {
    const pp = (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot();
    pp?.setState({ axes: "vertical" });
  });
  await page.setViewportSize({ width: 360, height: 700 });
  await page.waitForFunction(() => {
    const pp = (window as unknown as ProbeWindow).__parallelProbe.instance.parallelPlot();
    return (
      pp !== null &&
      pp.state.width < 400 &&
      pp.scroller_ref.current !== null &&
      pp.scroller_ref.current.scrollWidth > pp.scroller_ref.current.clientWidth
    );
  });
  await settle(page);
  await takeSamples(page);
  for (let step = 0; step < steps; ++step) {
    await page.evaluate(
      ({ step, steps }) => {
        const probe = (window as unknown as ProbeWindow).__parallelProbe;
        const pp = probe.instance.parallelPlot();
        const scroller = pp?.scroller_ref.current;
        if (!pp || !scroller || scroller.scrollWidth <= scroller.clientWidth) {
          throw new Error("Benchmark must overflow horizontally");
        }
        const start = performance.now();
        scroller.scrollLeft = ((scroller.scrollWidth - scroller.clientWidth) * (step + 1)) / steps;
        pp.onScroll();
        probe.samples.push({ stage: "scrollCpu", milliseconds: performance.now() - start });
      },
      { step, steps },
    );
    await settle(page);
  }
  const scroll = await takeSamples(page);
  return { full, recompute, brush, release, drag, dragEdge, drag60, dragEdge60, axis, scroll };
}

/** How long a brush drag lasts: across a fifth of the axis and back. */
const DRAG_MS = 1000;

/**
 * Drags the brush left by the settled steps, by its body ("move") or its top
 * edge, across a fifth of the axis and back over DRAG_MS, as a hand does.
 * Moves come on animation frames: every one, or at most `inputHz` times a
 * second, as a 60 Hz pointer would on a faster display. Each image is timed
 * from the latest input it shows to its arrival on the page ("inputToImage");
 * "dragFrame" holds the animation frame intervals and "dragInputs" counts the
 * moves.
 */
export async function measureBrushDrag(
  page: Page,
  part: "move" | "top",
  inputHz: number | null = null,
): Promise<Sample[]> {
  await settle(page);
  await takeSamples(page);
  await page.evaluate(
    async ({ part, duration, inputHz }) => {
      const probe = (window as unknown as ProbeWindow).__parallelProbe;
      const pp = probe.instance.parallelPlot() as unknown as ProbePlot;
      const dimension = pp.state.dimensions[1];
      const axis = Array.from(document.querySelectorAll<SVGGElement>("g.dimension")).find(
        (node) => (node as SVGGElement & { __data__: string }).__data__ === dimension,
      );
      const band = axis?.querySelector<SVGElement>("[data-brush-id]");
      const target =
        part === "move" ? band : band?.querySelector<SVGElement>(`[data-edge="${part}"]`);
      if (!band || !target) throw new Error(`No ${part} target on the benchmark brush`);
      const span = (
        pp as unknown as { brushSpans: (dimension: string) => { top: number; bottom: number }[] }
      ).brushSpans(dimension)[0];
      if (span === undefined) throw new Error("The benchmark axis has no brush");
      const origin = part === "move" ? (span.top + span.bottom) / 2 : span.top;
      pp.startBrushGesture({ sourceEvent: { target }, y: origin }, dimension);
      // A frame within a millisecond of the input period still takes the move.
      const period = inputHz === null ? 0 : 1000 / inputHz - 1;
      const start = await new Promise<number>(requestAnimationFrame);
      let previous = start;
      let input = Number.NEGATIVE_INFINITY;
      for (let now = start; now - start < duration; ) {
        now = await new Promise<number>(requestAnimationFrame);
        probe.samples.push({ stage: "dragFrame", milliseconds: now - previous });
        previous = now;
        // The last frame always moves, back to where the drag started.
        if (now - input < period && now - start < duration) continue;
        input = now;
        const phase = Math.min(1, (now - start) / duration);
        const offset = pp.h * 0.2 * (phase < 0.5 ? 2 * phase : 2 - 2 * phase);
        pp.continueBrushGesture(origin - offset);
        probe.samples.push({ stage: "dragInputs", milliseconds: 1 });
      }
    },
    { part, duration: DRAG_MS, inputHz },
  );
  await settle(page);
  const samples = await takeSamples(page);
  await page.evaluate(() => {
    const pp = (
      window as unknown as ProbeWindow
    ).__parallelProbe.instance.parallelPlot() as unknown as ProbePlot;
    pp.endBrushGesture();
  });
  await settle(page);
  await takeSamples(page);
  return samples;
}

function summarize(samples: Sample[]) {
  return Object.fromEntries(
    [...new Set(samples.map((sample) => sample.stage))].map((stage) => {
      const values = samples
        .filter((sample) => sample.stage === stage)
        .map((sample) => sample.milliseconds);
      return [
        stage,
        { count: values.length, p50: quantile(values, 0.5), p95: quantile(values, 0.95) },
      ];
    }),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      rows: { type: "string", default: "1000000" },
      columns: { type: "string", default: "10" },
      steps: { type: "string", default: "8" },
      reps: { type: "string", default: "3" },
      backend: { type: "string", default: "swiftshader" },
      quality: { type: "string", default: "full" },
      out: { type: "string" },
      label: { type: "string", default: "baseline" },
      "timeout-ms": { type: "string", default: "180000" },
    },
  });
  const [rows, columns, steps, reps] = [values.rows, values.columns, values.steps, values.reps].map(
    (value) => Number(value),
  );
  if (![rows, columns, steps, reps].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("Rows, columns, steps, and reps must be positive integers");
  }
  const timeoutMs = Number(values["timeout-ms"]);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("Attempt timeout must be a positive integer in milliseconds");
  }
  if (values.backend !== "swiftshader" && values.backend !== "hardware") {
    throw new Error("Backend must be swiftshader or hardware");
  }
  const quality = values.quality;
  if (quality !== "full" && quality !== "low" && quality !== "auto") {
    throw new Error("Quality must be full, low, or auto");
  }
  const server = await chromium.launchServer({
    ...(values.backend === "hardware" ? { channel: "chromium" } : {}),
    args: [
      "--js-flags=--max-old-space-size=8192",
      ...(values.backend === "swiftshader"
        ? SWIFTSHADER_FLAGS
        : ["--ignore-gpu-blocklist", "--enable-gpu-rasterization"]),
    ],
  });
  const browser = await chromium.connect(server.wsEndpoint());
  const runs = [];
  try {
    attempts: for (const discrete of [false, true]) {
      for (let rep = 0; rep < reps; ++rep) {
        const context = await browser.newContext({ viewport: { width: 1000, height: 700 } });
        const page = await context.newPage();
        const abort = await createBenchmarkAbort(page, () => server.kill());
        const attemptStart = performance.now();
        const pageErrors: string[] = [];
        let stage = "starting";
        let crashed = false;
        page.on("pageerror", (error) => pageErrors.push(error.message));
        page.on("crash", () => {
          crashed = true;
        });
        try {
          const result = await withDeadline(
            async () => {
              const load = await loadParallelBenchmark(
                page,
                { rows, columns, discrete, seed: 20261109 },
                quality,
                (next) => {
                  stage = next;
                },
              );
              stage = "gesture measurements";
              process.stderr.write(
                `${values.backend} ${discrete ? "integer" : "continuous"} loaded in ${load.firstFrameMs.toFixed(0)} ms\n`,
              );
              const samples = await measureParallelBenchmark(page, steps);
              if (pageErrors.length > 0) {
                throw new Error(pageErrors.join("\n"));
              }
              const summary = Object.fromEntries(
                Object.entries(samples).map(([name, samples]) => [name, summarize(samples)]),
              );
              return { discrete, rep, ...load, summary, samples };
            },
            timeoutMs,
            () =>
              `Parallel benchmark (${rows} rows, ${discrete ? "integer" : "continuous"}), last stage: ${stage}`,
            abort,
          );
          runs.push(result);
          console.log(JSON.stringify({ ...result, samples: undefined }));
        } catch (error) {
          const result = {
            discrete,
            rep,
            elapsedMs: performance.now() - attemptStart,
            stage,
            crashed,
            error: crashed
              ? `Browser page crashed during ${stage}`
              : error instanceof Error
                ? error.message
                : String(error),
          };
          runs.push(result);
          console.log(JSON.stringify(result));
          process.exitCode = 1;
        } finally {
          if (values.out !== undefined) {
            writeFileSync(
              values.out,
              JSON.stringify({ label: values.label, rows, columns, steps, quality, runs }, null, 2),
            );
          }
          if (browser.isConnected()) await context.close();
        }
        if (!browser.isConnected()) break attempts;
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
