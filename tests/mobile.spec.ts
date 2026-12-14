import type { Page } from "@playwright/test";
import type { HiPlot } from "../src/component";
import { expect, test } from "./fixtures";
import { loadDemo } from "./plot";
import { brushBand, brushesOn, Finger, onAxis } from "./touch";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const PHONE_SIDEWAYS = { ...PHONE, viewport: { width: 844, height: 390 } };

const plotRoot = (page: Page) => page.locator(".pplot-root");

/** How far the page and the plot in it are scrolled down, together. */
async function scrollTop(page: Page): Promise<number> {
  return page
    .getByTestId("pplot-scroller")
    .evaluate((scroller) => window.scrollY + scroller.scrollTop);
}

/** Uploads a CSV of `columns` numeric columns, named metric_0 and up. */
async function loadColumns(page: Page, columns: number): Promise<void> {
  const names = Array.from({ length: columns }, (_, i) => `metric_${i}`);
  const rows = Array.from({ length: 40 }, (_, r) => names.map((_, c) => (r * (c + 3)) % 37));
  await page.goto("/?provider=upload");
  await page.locator("input[type=file]").setInputFiles({
    name: "wide.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([names, ...rows].map((row) => row.join(",")).join("\n")),
  });
  await page.waitForSelector("svg g.dimension", { state: "attached" });
}

/** The columns shown, in order across the axes. */
const shownColumns = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const plot = (
      window as unknown as { hiplot_last_instance: HiPlot }
    ).hiplot_last_instance.parallelPlot();
    if (plot === null) throw new Error("No parallel plot");
    return plot.state.dimensions;
  });

test.describe("on a phone held upright", () => {
  test.use(PHONE);

  test("axes are stacked down the page and all fit the screen's width", async ({ page }) => {
    await loadDemo(page);
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "horizontal");
    const columns = await shownColumns(page);
    let above = Number.NEGATIVE_INFINITY;
    for (const column of columns) {
      const box = await brushBand(page, column).boundingBox();
      if (box === null) throw new Error(`No axis for ${column}`);
      expect(box.width).toBeGreaterThan(300);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y).toBeGreaterThan(above);
      above = box.y;
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  });

  test("tick labels read upright, stay on screen and never overlap", async ({ page }) => {
    await loadDemo(page);
    const overlaps = await page.locator("svg g.dimension").evaluateAll((axes) =>
      axes.flatMap((axis) => {
        const boxes = Array.from(axis.querySelectorAll<SVGTextElement>(".tick text"))
          .map((text) => text.getBoundingClientRect())
          .filter((box) => box.width > 0)
          .sort((a, b) => a.left - b.left);
        return boxes.filter(
          (box, i) =>
            box.left < 0 ||
            box.right > window.innerWidth ||
            box.height > 24 ||
            (i > 0 && box.left < boxes[i - 1].right),
        );
      }),
    );
    expect(overlaps).toEqual([]);
  });

  test("a swipe up over an axis scrolls the page and brushes nothing", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    const from = await onAxis(page, column, 0.5);
    await finger.drag(from, { x: from.x + 12, y: from.y - 200 });
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(80);
    expect(await brushesOn(page, column)).toEqual([]);
  });

  test("a scroll that starts on a brushed axis leaves its brushes as they were", async ({
    page,
  }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.3), await onAxis(page, column, 0.6));
    const brushes = await brushesOn(page, column);
    expect(brushes).toHaveLength(1);
    const inside = await onAxis(page, column, 0.45);
    await finger.drag(inside, { x: inside.x, y: inside.y - 200 });
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(80);
    expect(await brushesOn(page, column)).toEqual(brushes);
  });

  test("a sideways drag along an axis brushes without scrolling", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    const from = await onAxis(page, column, 0.3);
    const to = await onAxis(page, column, 0.7);
    await finger.drag(from, { x: to.x, y: to.y + 25 });
    const [[start, end]] = await brushesOn(page, column);
    expect(start).toBeCloseTo(0.3, 1);
    expect(end).toBeCloseTo(0.7, 1);
    expect(await scrollTop(page)).toBe(0);
  });

  test("a press beside a brush edge resizes the brush rather than adding one", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.3), await onAxis(page, column, 0.5));
    const edge = await onAxis(page, column, 0.5);
    await finger.drag({ x: edge.x + 22, y: edge.y }, { x: edge.x + 92, y: edge.y });
    const brushes = await brushesOn(page, column);
    expect(brushes).toHaveLength(1);
    expect(brushes[0][0]).toBeCloseTo(0.3, 1);
    expect(brushes[0][1]).toBeGreaterThan(0.6);
  });

  test("a tap picks a brush, and a tap on the picked brush removes it", async ({ page }) => {
    await loadDemo(page);
    const [, column, other] = await shownColumns(page);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.2), await onAxis(page, column, 0.5));
    // Elsewhere on the axis: lets go of the brush, and removes nothing.
    await finger.tap(await onAxis(page, column, 0.9));
    expect(await brushesOn(page, column)).toHaveLength(1);
    await finger.tap(await onAxis(page, other, 0.5));
    await finger.tap(await onAxis(page, column, 0.35));
    expect(await brushesOn(page, column)).toHaveLength(1);
    await finger.tap(await onAxis(page, column, 0.35));
    await expect.poll(() => brushesOn(page, column)).toEqual([]);
  });

  test("a second finger takes a brush being drawn back", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    const from = await onAxis(page, column, 0.3);
    const to = await onAxis(page, column, 0.6);
    await finger.down(from);
    await finger.glide(from, to);
    expect(await brushesOn(page, column)).toHaveLength(1);
    await finger.send("touchStart", [to, { x: to.x + 40, y: to.y + 120 }]);
    await finger.up();
    expect(await brushesOn(page, column)).toEqual([]);
  });

  test("a tap on an axis title opens its menu", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    const title = await page.locator(`.pplot-label[data-dimension="${column}"]`).boundingBox();
    if (title === null) throw new Error("No title");
    await finger.tap({ x: title.x + title.width / 2, y: title.y + title.height / 2 });
    await expect(page.locator(".context-menu.show")).toBeVisible();
    await page.locator(".context-menu.show").getByText("Hide axis").tap();
    await expect.poll(() => shownColumns(page)).not.toContain(column);
  });

  test("dragging a grip down the page moves its axis", async ({ page }) => {
    await loadDemo(page);
    const before = await shownColumns(page);
    const finger = await Finger.on(page);
    const grip = await page
      .locator("svg g.dimension", {
        has: page.locator(`.pplot-label[data-dimension="${before[0]}"]`),
      })
      .locator(".pplot-grip circle")
      .first()
      .boundingBox();
    if (grip === null) throw new Error("No grip");
    const next = await onAxis(page, before[1], 0.5);
    await finger.drag(grip, { x: grip.x, y: next.y + 15 });
    await expect.poll(() => shownColumns(page)).toEqual([before[1], before[0], ...before.slice(2)]);
    expect(await scrollTop(page)).toBe(0);
  });

  test("more axes than fit scroll in the plot, swipes over its axes included", async ({ page }) => {
    await loadColumns(page, 30);
    const scroller = page.getByTestId("pplot-scroller");
    expect(await scroller.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(400);
    const columns = await shownColumns(page);
    const finger = await Finger.on(page);
    const from = await onAxis(page, columns[4], 0.5);
    await finger.drag(from, { x: from.x, y: from.y - 220 });
    await expect.poll(() => scroller.evaluate((e) => e.scrollTop)).toBeGreaterThan(100);
    const shift = await page.evaluate(() => {
      const plot = (
        window as unknown as { hiplot_last_instance: HiPlot }
      ).hiplot_last_instance.parallelPlot();
      return { drawn: plot?.scrollLeft, scrolled: plot?.scroller_ref.current?.scrollTop };
    });
    expect(shift.drawn).toBe(shift.scrolled);
    expect(await brushesOn(page, columns[4])).toEqual([]);
  });

  test("the plot's controls are whole, thumb-sized and over the plot", async ({ page }) => {
    await loadDemo(page);
    for (const name of [/^Columns/, "Reset brushes", "View"]) {
      const box = await page
        .getByTestId("plot-toolbar")
        .getByRole("button", { name })
        .first()
        .boundingBox();
      if (box === null) throw new Error(`No ${name}`);
      expect(box.height).toBeGreaterThanOrEqual(40);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await page.getByTestId("more-button").tap();
    await expect(page.getByRole("button", { name: "Export" })).toBeVisible();
    await page.getByRole("button", { name: "Dark" }).tap();
    await expect(page.locator(".hip_thm--dark")).toBeVisible();
    await page.getByRole("button", { name: "Help" }).tap();
    await expect(page.getByText("Step 1/4")).toBeVisible();
  });

  test("the View menu turns the axes, and turning them back follows the screen again", async ({
    page,
  }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.3), await onAxis(page, column, 0.7));
    const selected = await page.getByTestId("selection-count").textContent();
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Vertical axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    expect(await brushesOn(page, column)).toHaveLength(1);
    await expect(page.getByTestId("selection-count")).toHaveText(selected ?? "");
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Horizontal axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "horizontal");
    await page.setViewportSize(PHONE_SIDEWAYS.viewport);
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    expect(await brushesOn(page, column)).toHaveLength(1);
  });

  test("dragging the bar under the plot resizes it", async ({ page }) => {
    await loadDemo(page);
    const height = async () => (await plotRoot(page).boundingBox())?.height ?? 0;
    const before = await height();
    const bar = await page.getByTestId("resize-handle").first().boundingBox();
    if (bar === null) throw new Error("No resize handle");
    const from = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
    const finger = await Finger.on(page);
    await finger.drag(from, { x: from.x, y: from.y - 90 });
    await expect.poll(height).toBeLessThan(before - 60);
  });
});

test.describe("scatter plots on a phone", () => {
  test.use(PHONE);

  /** The zoomed extent of the plot's x axis, as its tick labels. */
  const xTicks = (page: Page) =>
    page
      .getByTestId("scatter-panel")
      .first()
      .locator("g.axis_render")
      .first()
      .locator(".tick text")
      .allTextContents();

  test("swipes over an XY plot scroll, sideways drags zoom and a tap zooms out", async ({
    page,
  }) => {
    await loadDemo(page);
    const panel = page.getByTestId("scatter-panel").first();
    const overlay = panel.locator("g.brush rect.overlay");
    // The plot is drawn again once its first layout settles, under any touch by then.
    await page.waitForTimeout(500);
    await overlay.scrollIntoViewIfNeeded();
    const box = await overlay.boundingBox();
    if (box === null) throw new Error("No plot");
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const whole = await xTicks(page);
    const finger = await Finger.on(page);
    const before = await scrollTop(page);
    await finger.drag(middle, { x: middle.x, y: middle.y + 150 });
    await expect.poll(() => scrollTop(page)).toBeLessThan(before - 60);
    expect(await xTicks(page)).toEqual(whole);

    await page.waitForTimeout(400);
    const moved = await overlay.boundingBox();
    if (moved === null) throw new Error("No plot");
    const from = { x: moved.x + moved.width * 0.3, y: moved.y + moved.height * 0.3 };
    await finger.drag(from, { x: from.x + moved.width * 0.3, y: from.y + moved.height * 0.3 });
    await expect.poll(() => xTicks(page)).not.toEqual(whole);
    await page.waitForTimeout(600);
    await finger.tap(from);
    await expect.poll(() => xTicks(page)).toEqual(whole);
  });
});

test.describe("on a phone held sideways", () => {
  test.use(PHONE_SIDEWAYS);

  test("swiping sideways over an axis scrolls the axes and brushes nothing", async ({ page }) => {
    await loadColumns(page, 30);
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    const columns = await shownColumns(page);
    const scroller = page.getByTestId("pplot-scroller");
    await scroller.scrollIntoViewIfNeeded();
    const finger = await Finger.on(page);
    const from = await onAxis(page, columns[6], 0.3);
    await finger.drag(from, { x: from.x - 250, y: from.y + 10 });
    await expect.poll(() => scroller.evaluate((e) => e.scrollLeft)).toBeGreaterThan(100);
    expect(await brushesOn(page, columns[6])).toEqual([]);
  });

  test("the plot leaves part of the screen to scroll the page with", async ({ page }) => {
    await loadDemo(page);
    const box = await plotRoot(page).boundingBox();
    expect(box?.height).toBeLessThan(390);
  });

  test("dragging down along an axis brushes it", async ({ page }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    await plotRoot(page).evaluate((plot) => plot.scrollIntoView());
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.2), await onAxis(page, column, 0.6));
    const [[start, end]] = await brushesOn(page, column);
    expect(start).toBeCloseTo(0.2, 1);
    expect(end).toBeCloseTo(0.6, 1);
  });
});

test("a narrow window with a mouse stacks the axes, brushed by dragging sideways", async ({
  page,
}) => {
  await page.setViewportSize({ width: 560, height: 900 });
  await loadDemo(page);
  await expect(plotRoot(page)).toHaveAttribute("data-axes", "horizontal");
  const [, column] = await shownColumns(page);
  const from = await onAxis(page, column, 0.25);
  const to = await onAxis(page, column, 0.55);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  const [[start, end]] = await brushesOn(page, column);
  expect(start).toBeCloseTo(0.25, 1);
  expect(end).toBeCloseTo(0.55, 1);
});
