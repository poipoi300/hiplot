import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { loadDemo, pickColumn } from "./plot";
import { axisOf, brushesOn, Finger, loadColumns, loadRows, onAxis, shownColumns } from "./touch";

/** What a finger does where one gesture could be taken for another. */

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const menu = (page: Page) => page.locator(".context-menu.show");

async function titleBox(page: Page, column: string) {
  const box = await page.locator(`.pplot-label[data-dimension="${column}"]`).boundingBox();
  if (box === null) throw new Error(`No title for ${column}`);
  return box;
}

test("a nudge too short for the browser to report as a move resizes the brush", async ({
  page,
}) => {
  await loadDemo(page);
  const [, column] = await shownColumns(page);
  const finger = await Finger.on(page);
  await finger.drag(await onAxis(page, column, 0.3), await onAxis(page, column, 0.6));
  const [[start, end]] = await brushesOn(page, column);
  const edge = await onAxis(page, column, 0.6);
  for (const nudge of [8, -10, 12]) {
    await finger.drag(edge, { x: edge.x + nudge, y: edge.y });
    expect(await brushesOn(page, column)).toHaveLength(1);
  }
  const [[from, to]] = await brushesOn(page, column);
  expect(from).toBeCloseTo(start, 6);
  expect(to).toBeGreaterThan(end + 0.015);
});

test("a brush edge dragged into the end of its axis keeps the brush", async ({ page }) => {
  await loadDemo(page);
  const [, column] = await shownColumns(page);
  const finger = await Finger.on(page);
  const high = await onAxis(page, column, 1);
  await finger.drag(await onAxis(page, column, 0.6), { x: high.x + 10, y: high.y });
  expect(await brushesOn(page, column)).toHaveLength(1);
  await finger.drag({ x: high.x + 7.5, y: high.y }, { x: high.x - 0.5, y: high.y });
  expect(await brushesOn(page, column)).toHaveLength(1);
});

test("a scroll that wobbles once the axes move brushes nothing", async ({ page }) => {
  await loadColumns(page, 30);
  const column = (await shownColumns(page))[4];
  const from = await onAxis(page, column, 0.5);
  const finger = await Finger.on(page);
  await finger.down(from);
  await finger.glide(from, { x: from.x + 4, y: from.y - 30 }, 3);
  await finger.glide({ x: from.x + 4, y: from.y - 30 }, { x: from.x + 45, y: from.y - 60 }, 8);
  await finger.up();
  expect(await brushesOn(page, column)).toEqual([]);
});

test("a phone turned under a brush being resized takes the resize back", async ({ page }) => {
  await loadDemo(page);
  const [, column] = await shownColumns(page);
  const finger = await Finger.on(page);
  await finger.drag(await onAxis(page, column, 0.3), await onAxis(page, column, 0.5));
  // Upright axes run down the page from their high end.
  const before = (await brushesOn(page, column)).map(([a, b]) => [1 - b, 1 - a]);
  const edge = await onAxis(page, column, 0.5);
  const moved = { x: edge.x + 60, y: edge.y };
  await finger.down(edge);
  await finger.glide(edge, moved);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator(".pplot-root")).toHaveAttribute("data-axes", "vertical");
  await finger.send("touchMove", [{ x: moved.x + 30, y: moved.y }]);
  await finger.up();
  const after = await brushesOn(page, column);
  expect(after).toHaveLength(1);
  expect(after[0][0]).toBeCloseTo(before[0][0], 6);
  expect(after[0][1]).toBeCloseTo(before[0][1], 6);
});

test("a finger that wanders off a title and back opens no menu", async ({ page }) => {
  await loadRows(
    page,
    ["a_long_axis_title", "other"],
    [
      [1, 2],
      [3, 4],
    ],
  );
  const box = await titleBox(page, "a_long_axis_title");
  const at = { x: box.x + box.width * 0.75, y: box.y + box.height / 2 };
  const finger = await Finger.on(page);
  await finger.down(at);
  await finger.glide(at, { x: at.x + 80, y: at.y });
  await finger.glide({ x: at.x + 80, y: at.y }, at);
  await finger.up();
  await expect(menu(page)).toHaveCount(0);
});

test("a swipe from the start of a title scrolls instead of moving the axis", async ({ page }) => {
  await loadRows(
    page,
    ["x", "y", "z", "w"],
    Array.from({ length: 20 }, (_, i) => [i, i * 2, i * 3, i * 4]),
  );
  const before = await shownColumns(page);
  const box = await titleBox(page, before[0]);
  const next = await onAxis(page, before[1], 0.5);
  const finger = await Finger.on(page);
  await finger.drag({ x: box.x + 2, y: box.y + box.height / 2 }, { x: box.x + 2, y: next.y + 20 });
  expect(await shownColumns(page)).toEqual(before);
});

test("a touch the browser takes from a grip opens no menu", async ({ page }) => {
  await loadDemo(page);
  const grip = page.locator(".pplot-grip").first();
  for (const type of ["touchstart", "touchcancel"]) {
    await grip.evaluate((element, name) => {
      const { x, y } = element.getBoundingClientRect();
      const touch = new Touch({ identifier: 1, target: element, clientX: x, clientY: y });
      element.dispatchEvent(
        new TouchEvent(name, {
          bubbles: true,
          cancelable: true,
          view: window,
          touches: name === "touchstart" ? [touch] : [],
          targetTouches: name === "touchstart" ? [touch] : [],
          changedTouches: [touch],
        }),
      );
    }, type);
  }
  await expect(menu(page)).toHaveCount(0);
});

test("a mouse takes over from the finger that picked a brush", async ({ page }) => {
  await loadDemo(page);
  const [, touched, hovered] = await shownColumns(page);
  const finger = await Finger.on(page);
  await finger.drag(await onAxis(page, hovered, 0.2), await onAxis(page, hovered, 0.5));
  await finger.drag(await onAxis(page, touched, 0.2), await onAxis(page, touched, 0.5));
  const cross = axisOf(page, touched).locator(".pplot-brush-band g").first();
  await expect(cross).toBeVisible();
  const other = await onAxis(page, hovered, 0.35);
  await page.mouse.move(other.x, other.y);
  await expect(cross).toBeHidden();
});

test("a level drag over an XY plot zooms its x axis alone", async ({ page }) => {
  await loadDemo(page);
  const panel = page.getByTestId("scatter-panel").first();
  const overlay = panel.locator("g.brush rect.overlay");
  const ticks = (axis: number) =>
    panel.locator("g.axis_render").nth(axis).locator(".tick text").allTextContents();
  // The plot is drawn again once its first layout settles, under any touch by then.
  await page.waitForTimeout(500);
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  if (box === null) throw new Error("No plot");
  const [x, y] = [await ticks(0), await ticks(1)];
  const level = Math.round(box.y + box.height / 2);
  const finger = await Finger.on(page);
  await finger.drag(
    { x: box.x + box.width * 0.3, y: level },
    { x: box.x + box.width * 0.7, y: level },
  );
  await expect.poll(() => ticks(0)).not.toEqual(x);
  expect(await ticks(1)).toEqual(y);
});

test("a level drag back where it set out leaves an XY plot's zoom as it was", async ({ page }) => {
  await loadDemo(page);
  const panel = page.getByTestId("scatter-panel").first();
  const overlay = panel.locator("g.brush rect.overlay");
  const ticks = () =>
    panel.locator("g.axis_render").first().locator(".tick text").allTextContents();
  await page.waitForTimeout(500);
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  if (box === null) throw new Error("No plot");
  const before = await ticks();
  const from = { x: box.x + box.width * 0.4, y: Math.round(box.y + box.height / 2) };
  const finger = await Finger.on(page);
  await finger.down(from);
  await finger.glide(from, { x: from.x + 60, y: from.y });
  await finger.glide({ x: from.x + 60, y: from.y }, from);
  await finger.up();
  await page.waitForTimeout(300);
  expect(await ticks()).toEqual(before);
});

test("a drag over an XY plot that the browser calls off zooms nothing", async ({ page }) => {
  await loadDemo(page);
  const panel = page.getByTestId("scatter-panel").first();
  const overlay = panel.locator("g.brush rect.overlay");
  const ticks = () =>
    panel.locator("g.axis_render").first().locator(".tick text").allTextContents();
  await page.waitForTimeout(500);
  await overlay.scrollIntoViewIfNeeded();
  const box = await overlay.boundingBox();
  if (box === null) throw new Error("No plot");
  const before = await ticks();
  const from = { x: box.x + box.width * 0.2, y: box.y + box.height * 0.3 };
  const to = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.6 };
  const finger = await Finger.on(page);
  await finger.down(from);
  await finger.glide(from, to);
  await finger.send("touchCancel", []);
  await page.waitForTimeout(300);
  expect(await ticks()).toEqual(before);
  await expect(panel.locator("g.brush rect.selection")).toBeHidden();
});

test("a slow scroll from a scatter's axis label opens no menu on the way", async ({ page }) => {
  await loadDemo(page);
  const label = page.locator(".plotxy-label").first();
  await page.waitForTimeout(500);
  await label.scrollIntoViewIfNeeded();
  const box = await label.boundingBox();
  if (box === null) throw new Error("No scatter axis label");
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const finger = await Finger.on(page);
  await finger.down(start);
  for (let step = 1; step <= 10; ++step) {
    await finger.send("touchMove", [{ x: start.x, y: start.y + step * 3 }]);
    await page.waitForTimeout(65);
  }
  await expect(menu(page)).toHaveCount(0);
  await finger.up();
});

test("a swipe up or down leaves a 3D scatter as it was, and a sideways one turns it", async ({
  page,
}) => {
  await loadDemo(page);
  await page.getByRole("button", { name: "Add scatter plot" }).click();
  const panel = page.getByTestId("scatter-panel").last();
  await pickColumn(panel, "X", "lr");
  await pickColumn(panel, "Y", "exp_metric");
  await pickColumn(panel, "Z", "r");
  const canvas = panel.getByRole("img", { name: /3D scatter plot/ });
  await canvas.scrollIntoViewIfNeeded();
  const label = panel.locator("[data-axis-label='x-name']");
  await expect(label).toBeVisible();
  const before = await label.getAttribute("style");
  const scrolled = await page.evaluate(() => window.scrollY);
  const middle = async () => {
    const box = await canvas.boundingBox();
    if (box === null) throw new Error("No 3D plot");
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const from = await middle();
  const slow = { x: from.x, y: from.y + 9 };
  const finger = await Finger.on(page);
  await finger.down(from);
  await finger.glide(from, slow, 4);
  await finger.glide(slow, { x: from.x, y: from.y + 160 });
  await finger.up();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(scrolled - 60);
  expect(await label.getAttribute("style")).toBe(before);

  await page.waitForTimeout(400);
  const again = await middle();
  await finger.drag(again, { x: again.x + 80, y: again.y });
  await expect.poll(() => label.getAttribute("style")).not.toBe(before);
});
