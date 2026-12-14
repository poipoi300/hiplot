import { afterEach, expect, spyOn, test } from "bun:test";
import { NARROW_SCREEN, watchMedia } from "./media";

const media = new EventTarget();
const matchMedia = spyOn(window, "matchMedia").mockReturnValue(media as MediaQueryList);

afterEach(() => matchMedia.mockClear());

test("tells of changes until it is stopped", () => {
  const seen: boolean[] = [];
  const stop = watchMedia(NARROW_SCREEN, (matches) => seen.push(matches));
  const change = (matches: boolean) =>
    media.dispatchEvent(Object.assign(new Event("change"), { matches }));
  change(true);
  change(false);
  stop();
  change(true);
  expect(seen).toEqual([true, false]);
  matchMedia.mockRestore();
});
