import type { CDPSession, Locator, Page } from "@playwright/test";
import type { HiPlot } from "../src/component";

export interface Point {
  x: number;
  y: number;
}

/**
 * One finger on the page, through the browser's own input pipeline: unlike
 * dispatched TouchEvents, it scrolls what `touch-action` and the page let it,
 * and the browser cancels the touch when it does.
 */
export class Finger {
  private constructor(
    private readonly page: Page,
    private readonly session: CDPSession,
  ) {}

  static async on(page: Page): Promise<Finger> {
    return new Finger(page, await page.context().newCDPSession(page));
  }

  async down(at: Point): Promise<void> {
    await this.send("touchStart", [at]);
  }

  /** Moves from `from` to `to` in steps a frame apart, as a finger does. */
  async glide(from: Point, to: Point, steps = 12): Promise<void> {
    for (let step = 1; step <= steps; ++step) {
      await this.send("touchMove", [
        {
          x: from.x + ((to.x - from.x) * step) / steps,
          y: from.y + ((to.y - from.y) * step) / steps,
        },
      ]);
      await this.page.evaluate(() => new Promise(requestAnimationFrame));
    }
  }

  async up(): Promise<void> {
    await this.send("touchEnd", []);
  }

  async drag(from: Point, to: Point): Promise<void> {
    await this.down(from);
    await this.glide(from, to);
    await this.up();
  }

  async tap(at: Point): Promise<void> {
    await this.down(at);
    await this.up();
  }

  async send(
    type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
    touchPoints: Point[],
  ): Promise<void> {
    await this.session.send("Input.dispatchTouchEvent", { type, touchPoints });
  }
}

/** The part of the plot's element tree that draws one axis. */
export const axisOf = (page: Page, column: string): Locator =>
  page.locator("svg g.dimension", {
    has: page.locator(`.pplot-label[data-dimension="${column}"]`),
  });

/** The brush band of an axis, which holds its line in its middle. */
export const brushBand = (page: Page, column: string): Locator =>
  axisOf(page, column).locator(".pplot-brush rect.overlay");

/** The point a fraction of the way along a column's axis on screen, from the left or the top. */
export async function onAxis(page: Page, column: string, fraction: number): Promise<Point> {
  const box = await brushBand(page, column).boundingBox();
  if (box === null) throw new Error(`No axis for ${column}`);
  return box.width > box.height
    ? { x: box.x + box.width * fraction, y: box.y + box.height / 2 }
    : { x: box.x + box.width / 2, y: box.y + box.height * fraction };
}

/** The columns shown, in order across the axes. */
export const shownColumns = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const plot = (
      window as unknown as { hiplot_last_instance: HiPlot }
    ).hiplot_last_instance.parallelPlot();
    if (plot === null) throw new Error("No parallel plot");
    return plot.state.dimensions;
  });

/** Uploads rows of `names` as a CSV file, and waits for their axes. */
export async function loadRows(
  page: Page,
  names: string[],
  rows: (string | number)[][],
): Promise<void> {
  if (!page.url().includes("provider=upload")) {
    await page.goto("/?provider=upload");
  }
  await page.locator("input[type=file]").setInputFiles({
    name: "rows.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([names, ...rows].map((row) => row.join(",")).join("\n")),
  });
  await page.waitForSelector(`.pplot-label[data-dimension="${names[0]}"]`, { state: "attached" });
}

/** Uploads `columns` numeric columns, named metric_0 and up. */
export async function loadColumns(page: Page, columns: number): Promise<void> {
  const names = Array.from({ length: columns }, (_, i) => `metric_${i}`);
  const rows = Array.from({ length: 40 }, (_, r) => names.map((_, c) => (r * (c + 3)) % 37));
  await loadRows(page, names, rows);
}

/** The brushes of an axis, as fractions of its length on screen from the left or the top. */
export async function brushesOn(page: Page, column: string): Promise<[number, number][]> {
  return page.evaluate((dimension) => {
    const plot = (
      window as unknown as { hiplot_last_instance: HiPlot }
    ).hiplot_last_instance.parallelPlot();
    if (plot === null) throw new Error("No parallel plot");
    const spans = plot.brushSpans(dimension);
    return plot.direction === "horizontal"
      ? spans.map(({ top, bottom }): [number, number] => [1 - bottom / plot.h, 1 - top / plot.h])
      : spans.map(({ top, bottom }): [number, number] => [top / plot.h, bottom / plot.h]);
  }, column);
}
