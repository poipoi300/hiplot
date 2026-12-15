import { expect, test } from "./fixtures";
import { Finger, loadColumns } from "./touch";

/** The plot's own scrollbar, which Playwright's browsers hide unless told not to. */

test.use({
  hasTouch: true,
  isMobile: true,
  launchOptions: {
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: [
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      "--enable-gpu-rasterization",
    ],
  },
});

for (const { held, viewport } of [
  { held: "upright", viewport: { width: 390, height: 844 } },
  { held: "sideways", viewport: { width: 844, height: 390 } },
]) {
  test(`a finger drags the scrollbar of a plot on a phone held ${held}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await loadColumns(page, 36);
    const scroller = page.getByTestId("pplot-scroller");
    await scroller.evaluate((element) => element.scrollIntoView({ block: "end" }));
    const box = await scroller.boundingBox();
    if (box === null) throw new Error("No scroller");
    const upright = held === "upright";
    // In the middle of the bar, which is wide enough for a fingertip to find.
    const from = upright
      ? { x: box.x + box.width - 7, y: box.y + 35 }
      : { x: box.x + 35, y: box.y + box.height - 7 };
    const finger = await Finger.on(page);
    await finger.drag(from, upright ? { ...from, y: from.y + 120 } : { ...from, x: from.x + 120 });
    const offset = () => scroller.evaluate((element) => element.scrollTop + element.scrollLeft);
    await expect.poll(offset).toBeGreaterThan(60);
    // The bar takes the drag: no axis under it is brushed, and the page stays.
    const thickness = await scroller.evaluate((element) => {
      const { offsetWidth, offsetHeight, clientWidth, clientHeight } = element as HTMLElement;
      return Math.max(offsetWidth - clientWidth, offsetHeight - clientHeight);
    });
    expect(thickness).toBe(14);
    await expect(page.getByRole("button", { name: "Reset brushes" })).toBeDisabled();
  });
}
