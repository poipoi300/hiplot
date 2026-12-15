import type { Page } from "@playwright/test";
import type { HiPlot } from "../src/component";
import { expect, test } from "./fixtures";
import { loadDemo } from "./plot";
import {
  axisOf,
  brushBand,
  brushesOn,
  Finger,
  loadColumns,
  loadRows,
  onAxis,
  shownColumns,
} from "./touch";

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const PHONE_SIDEWAYS = { ...PHONE, viewport: { width: 844, height: 390 } };

const plotRoot = (page: Page) => page.locator(".pplot-root");

/** How far the page and the plot in it are scrolled down, together. */
async function scrollTop(page: Page): Promise<number> {
  return page
    .getByTestId("pplot-scroller")
    .evaluate((scroller) => window.scrollY + scroller.scrollTop);
}

/** Brushes an axis at fractions of its length, from its high end. */
const setBrushes = (page: Page, column: string, spans: [number, number][]): Promise<void> =>
  page.evaluate(
    ([dimension, fractions]) => {
      const plot = (
        window as unknown as { hiplot_last_instance: HiPlot }
      ).hiplot_last_instance.parallelPlot();
      if (plot === null) throw new Error("No parallel plot");
      plot.setBrushes(
        dimension,
        fractions.map(([from, to]) => [from * plot.h, to * plot.h]),
      );
    },
    [column, spans] as const,
  );

/** The values at the ends of the one brush of a numeric axis. */
const brushedValues = (page: Page, column: string): Promise<[number, number]> =>
  page.evaluate((dimension) => {
    const plot = (
      window as unknown as { hiplot_last_instance: HiPlot }
    ).hiplot_last_instance.parallelPlot();
    const scale = plot?.yscale[dimension];
    const span = plot?.brushSpans(dimension)[0];
    if (scale?.kind !== "continuous" || span === undefined) throw new Error("No numeric brush");
    return [scale.invert(span.top), scale.invert(span.bottom)];
  }, column);

/**
 * Where the column menu is when it first shows, before any later frame can
 * move it, after a right-click or long press at `x` on the title of an axis.
 */
const menuOnOpening = (
  page: Page,
  column: string,
  x: number,
): Promise<{ left: number; right: number }> =>
  page.evaluate(
    ([dimension, clientX]) =>
      new Promise((resolve, reject) => {
        const title = document.querySelector(`.pplot-label[data-dimension="${dimension}"]`);
        const menu = document.querySelector(".context-menu");
        if (title === null || menu === null) {
          reject(new Error("No title or menu"));
          return;
        }
        const watcher = new MutationObserver(() => {
          watcher.disconnect();
          const { left, right } = menu.getBoundingClientRect();
          resolve({ left, right });
        });
        watcher.observe(menu, { attributes: true });
        const { top, height } = title.getBoundingClientRect();
        title.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY: top + height / 2,
          }),
        );
      }),
    [column, x] as const,
  );

/** A point on the title of an axis, clear of its grip. */
async function titleOf(page: Page, column: string): Promise<{ x: number; y: number }> {
  const box = await page.locator(`.pplot-label[data-dimension="${column}"]`).boundingBox();
  if (box === null) throw new Error(`No title for ${column}`);
  return { x: box.x + box.width * 0.75, y: box.y + box.height / 2 };
}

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

  test("a tap picks a brush, and a tap on its cross removes it", async ({ page }) => {
    await loadDemo(page);
    const [, column, other] = await shownColumns(page);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, column, 0.2), await onAxis(page, column, 0.6));
    // Elsewhere on the axis: lets go of the brush, and removes nothing.
    await finger.tap(await onAxis(page, column, 0.9));
    expect(await brushesOn(page, column)).toHaveLength(1);
    await finger.tap(await onAxis(page, other, 0.5));
    await finger.tap(await onAxis(page, column, 0.4));
    expect(await brushesOn(page, column)).toHaveLength(1);
    // On the picked brush, but beside its cross.
    await finger.tap(await onAxis(page, column, 0.25));
    expect(await brushesOn(page, column)).toHaveLength(1);
    await finger.tap(await onAxis(page, column, 0.4));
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

  test("an axis menu opens whole on the screen, and stays there when opened again", async ({
    page,
  }) => {
    await loadDemo(page);
    const [, column] = await shownColumns(page);
    const { width } = PHONE.viewport;
    // The menu opens beside the finger, which near either edge would put it partly off the screen.
    for (const x of [20, width - 20]) {
      const first = await menuOnOpening(page, column, x);
      // A long press after the tap that opened it opens it a second time, a little further on.
      const again = await menuOnOpening(page, column, x + 2);
      for (const box of [first, again]) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
      }
      // Nor does it move once shown.
      const shown = await page.locator(".context-menu.show").evaluate(
        (menu) =>
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                const { left, right } = menu.getBoundingClientRect();
                resolve({ left, right });
              }),
            ),
          ),
      );
      expect(shown).toEqual(again);
      await page.keyboard.press("Escape");
    }
  });

  test("dragging a grip down the page moves its axis", async ({ page }) => {
    await loadDemo(page);
    const before = await shownColumns(page);
    const finger = await Finger.on(page);
    const grip = await axisOf(page, before[0]).locator(".pplot-grip circle").first().boundingBox();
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
    const count = page.getByTestId("selection-count");
    await expect(count).not.toContainText("1,000 of 1,000");
    const selected = await count.textContent();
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

  test("an axis direction picked by hand is there after a reload", async ({ page }) => {
    await loadDemo(page);
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Vertical axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    await page.reload();
    await page.waitForSelector("svg g.dimension", { state: "attached" });
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
  });

  test("a plot opens as tall as its own axes need, whatever was shown before", async ({ page }) => {
    const height = async () => (await plotRoot(page).boundingBox())?.height;
    await loadColumns(page, 2);
    expect(await height()).toBe(260);
    await loadColumns(page, 15);
    await expect(page.locator("svg g.dimension")).toHaveCount(15);
    expect(await height()).toBe(Math.round(844 * 0.72));
  });

  test("the brushes' numbers are told to a few pixels", async ({ page }) => {
    await loadColumns(page, 3);
    const finger = await Finger.on(page);
    await finger.drag(await onAxis(page, "metric_0", 0.3), await onAxis(page, "metric_0", 0.6));
    const tags = axisOf(page, "metric_0").locator(".pplot-brush-range");
    const before = await tags.allTextContents();
    const edge = await onAxis(page, "metric_0", 0.6);
    await finger.drag(edge, { x: edge.x + 7, y: edge.y });
    expect(await tags.allTextContents()).not.toEqual(before);
  });

  test("labels hidden for want of room never overlap once there is more", async ({ page }) => {
    const categories = Array.from({ length: 12 }, (_, i) => `category_${i}`);
    const rows = categories.map((category, i) => [i, category]);
    await page.setViewportSize({ width: 430, height: 844 });
    await loadRows(page, ["num", "cat"], rows);
    const width = () => plotRoot(page).evaluate((plot) => plot.getBoundingClientRect().width);
    const narrow = await width();
    await page.setViewportSize({ width: 440, height: 844 });
    await expect.poll(width).toBe(narrow + 10);
    // Past the pause after which a resize lays the plot out again.
    await page.waitForTimeout(300);
    const overlaps = await axisOf(page, "cat")
      .locator(".tick text")
      .evaluateAll((texts) => {
        const boxes = texts
          .map((text) => text.getBoundingClientRect())
          .filter((box) => box.width > 0)
          .sort((a, b) => a.left - b.left);
        return boxes.filter((box, i) => i > 0 && box.left < boxes[i - 1].right);
      });
    expect(overlaps).toEqual([]);
  });

  test("two brushes of unlike categories both keep their tags", async ({ page }) => {
    const categories = ["a", "b", "c", "d", "a_long_category_name_for_a_phone"];
    await loadRows(
      page,
      ["num", "cat"],
      Array.from({ length: 25 }, (_, i) => [i, categories[i % categories.length]]),
    );
    await setBrushes(page, "cat", [
      [0, 0.3],
      [0.7, 1],
    ]);
    await expect(axisOf(page, "cat").locator(".pplot-brush-range")).toHaveCount(4);
  });

  test("flow badges never overlap, and stay when the axes turn", async ({ page }) => {
    const rows = Array.from({ length: 12_000 }, (_, i) => [i % 100, `c${i % 7}`]);
    await loadRows(page, ["num", "cat"], rows);
    await setBrushes(page, "num", [[0, 0.9]]);
    const badges = page.getByTestId("flow-badge");
    await expect.poll(() => badges.count()).toBeGreaterThan(1);
    const boxes = await badges.evaluateAll((elements) =>
      elements
        .map((element) => element.getBoundingClientRect())
        .sort((a, b) => a.left - b.left)
        .map(({ left, right }) => ({ left, right })),
    );
    for (const [index, box] of boxes.slice(1).entries()) {
      expect(box.left).toBeGreaterThan(boxes[index].right);
    }
    expect(boxes[0].left).toBeGreaterThanOrEqual(0);
    expect(boxes[boxes.length - 1].right).toBeLessThanOrEqual(390);
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Vertical axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    expect(await badges.count()).toBeGreaterThan(1);
  });

  test("a brush covers the same values once the axes turn, missing values or not", async ({
    page,
  }) => {
    const rows = Array.from({ length: 30 }, (_, i) => [i, i % 10 === 0 ? "nan" : i]);
    await loadRows(page, ["whole", "gaps"], rows);
    await setBrushes(page, "gaps", [[0.3, 0.7]]);
    const before = await brushedValues(page, "gaps");
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Vertical axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    const after = await brushedValues(page, "gaps");
    expect(after[0]).toBeCloseTo(before[0], 6);
    expect(after[1]).toBeCloseTo(before[1], 6);
  });

  test("turning the axes lays them out once and draws one picture", async ({ page }) => {
    await loadDemo(page);
    // The first layout and its selection settle before anything is counted.
    await page.waitForTimeout(500);
    await page.evaluate(() => {
      const plot = (
        window as unknown as { hiplot_last_instance: HiPlot }
      ).hiplot_last_instance.parallelPlot();
      if (plot === null) throw new Error("No parallel plot");
      const counts = { draws: 0 };
      (window as unknown as { turned: typeof counts }).turned = counts;
      const draw = plot.redrawLines.bind(plot);
      plot.redrawLines = () => {
        counts.draws += 1;
        draw();
      };
    });
    await page.getByTestId("plot-view-button").tap();
    await page.getByRole("button", { name: "Vertical axes" }).tap();
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    // Past the pause after which a resize lays the plot out again.
    await page.waitForTimeout(300);
    const counts = await page.evaluate(
      () => (window as unknown as { turned: { draws: number } }).turned,
    );
    expect(counts).toEqual({ draws: 1 });
  });

  test("a tap beside an open panel or menu only closes it", async ({ page }) => {
    await loadDemo(page);
    const columns = await shownColumns(page);
    const [, column] = columns;
    const last = columns[columns.length - 1];
    const finger = await Finger.on(page);
    await page.getByTestId("plot-view-button").tap();
    const panel = page.getByRole("dialog", { name: "How the plot is drawn" });
    await expect(panel).toBeVisible();
    await finger.tap(await titleOf(page, last));
    await expect(panel).toBeHidden();
    await expect(page.locator(".context-menu.show")).toHaveCount(0);

    await finger.tap(await titleOf(page, column));
    const menu = page.locator(".context-menu.show");
    await expect(menu.locator(".menu-column")).toHaveText(column);
    await finger.tap({ x: 380, y: 830 });
    await expect(menu).toHaveCount(0);
    await finger.tap(await titleOf(page, column));
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
  });

  test("a panel whose field the page scrolls into view stays open with it", async ({ page }) => {
    await loadDemo(page);
    await page.getByTestId("columns-button").tap();
    const panel = page.getByRole("dialog", { name: "Columns shown as axes" });
    const search = panel.getByRole("combobox");
    await search.tap();
    await page.evaluate(() => window.scrollBy(0, 120));
    await page.waitForTimeout(200);
    await expect(panel).toBeVisible();
    await expect(search).toBeFocused();
    const [button, placed] = await Promise.all([
      page.getByTestId("columns-button").boundingBox(),
      panel.boundingBox(),
    ]);
    expect(placed?.y).toBeCloseTo((button?.y ?? 0) + (button?.height ?? 0) + 6, 0);
  });

  test("a panel stays whole above a phone's keyboard", async ({ page }) => {
    await loadDemo(page);
    await page.getByTestId("columns-button").tap();
    const panel = page.getByRole("dialog", { name: "Columns shown as axes" });
    await panel.getByRole("combobox").tap();
    // The keyboard takes height only.
    await page.setViewportSize({ width: 390, height: 400 });
    await expect
      .poll(async () => {
        const box = await panel.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= 400;
      })
      .toBe(true);
  });

  test("dragging the bar under the plot resizes it, for this direction of the axes", async ({
    page,
  }) => {
    await loadDemo(page);
    const height = async () => (await plotRoot(page).boundingBox())?.height ?? 0;
    const before = await height();
    const bar = await page.getByTestId("resize-handle").first().boundingBox();
    if (bar === null) throw new Error("No resize handle");
    const from = { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 };
    const finger = await Finger.on(page);
    await finger.drag(from, { x: from.x, y: from.y - 90 });
    await expect.poll(height).toBeLessThan(before - 60);
    const dragged = await height();
    await page.setViewportSize(PHONE_SIDEWAYS.viewport);
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
    expect(await height()).toBe(350);
    await page.setViewportSize(PHONE.viewport);
    await expect(plotRoot(page)).toHaveAttribute("data-axes", "horizontal");
    expect(await height()).toBe(dragged);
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

  test("an axis menu longer than the screen scrolls inside it", async ({ page }) => {
    await loadDemo(page);
    // A page with more above the plot than the menu has room for under its top.
    await page.evaluate(() => {
      const above = document.createElement("div");
      above.style.height = "100px";
      document.body.prepend(above);
    });
    const [, column] = await shownColumns(page);
    await page.locator(`.pplot-label[data-dimension="${column}"]`).click({ button: "right" });
    const menu = page.locator(".context-menu.show");
    await expect(menu).toBeVisible();
    await expect
      .poll(async () => {
        const box = await menu.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= 390;
      })
      .toBe(true);
    const last = menu.locator(".dropdown-item").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
  });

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

test("a plot follows the width of its column in a page that keeps its own", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 900 });
  await loadDemo(page);
  await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
  const resizeColumn = (width: string) =>
    plotRoot(page).evaluate((plot, value) => {
      const column = plot.parentElement?.parentElement;
      if (!column) throw new Error("The plot is in no column");
      column.style.width = value;
    }, width);
  await resizeColumn("500px");
  await expect(plotRoot(page)).toHaveAttribute("data-axes", "horizontal");
  // Hidden, as in another tab of a notebook, it waits as it is.
  await plotRoot(page).evaluate((plot) => {
    document.body.style.display = "none";
    return plot.clientWidth;
  });
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    document.body.style.display = "";
  });
  await resizeColumn("");
  await expect(plotRoot(page)).toHaveAttribute("data-axes", "vertical");
});

test("stacked axes are no taller than a short window on a tall screen", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: 560,
    height: 500,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1920,
    screenHeight: 1080,
  });
  await loadColumns(page, 20);
  expect((await plotRoot(page).boundingBox())?.height).toBeLessThan(500);
});
