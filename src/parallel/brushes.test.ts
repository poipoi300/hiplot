import { describe, expect, test } from "bun:test";
import { create_d3_scale, infertypes, scale_pixels_range } from "../infertypes";
import { d3_scale_categorical, type Scale } from "../lib/d3_scales";
import { PersistentStateInMemory } from "../lib/savedstate";
import { type DatapointValue, ParamType } from "../types";
import {
  type AxisBrush,
  type AxisInterval,
  brushesAfterClick,
  brushPartAt,
  coversWholeAxis,
  edgeBands,
  intervalPixels,
  isSavedBrushes,
  MOUSE_EDGE_REACH,
  mergeBrushes,
  pixelInterval,
  resizedInterval,
  savedBrushFor,
  savedBrushIntervals,
  savedBrushOf,
  TOUCH_EDGE_REACH,
} from "./brushes";
import {
  categoryTagTexts,
  type PlacedTag,
  placeBrushTags,
  type TaggedSpan,
  type TagMetrics,
} from "./brushtags";

const brush = (id: number, start: number, end: number): AxisBrush => ({ id, start, end });

describe("brush intervals", () => {
  test("positions follow the scale range, so an inverted axis keeps the values", () => {
    const interval = { start: 0.25, end: 0.5 };
    expect(intervalPixels([400, 0], interval)).toEqual({ top: 200, bottom: 300 });
    expect(intervalPixels([0, 400], interval)).toEqual({ top: 100, bottom: 200 });
  });

  test("pixels and positions convert both ways", () => {
    for (const range of [
      [400, 0],
      [0, 400],
    ] as const) {
      expect(pixelInterval(range, intervalPixels(range, { start: 0.1, end: 0.7 }))).toEqual({
        start: 0.1,
        end: 0.7,
      });
    }
  });
});

describe("merging brushes", () => {
  test("overlapping and touching brushes merge, keeping the oldest id", () => {
    expect(mergeBrushes([brush(3, 0.4, 0.6), brush(1, 0.5, 0.9), brush(2, 0.9, 1)], 0)).toEqual([
      brush(1, 0.4, 1),
    ]);
  });

  test("brushes further apart than the touching distance stay separate, sorted", () => {
    expect(mergeBrushes([brush(1, 0.5, 0.6), brush(2, 0.1, 0.2)], 0.01)).toEqual([
      brush(2, 0.1, 0.2),
      brush(1, 0.5, 0.6),
    ]);
    expect(mergeBrushes([brush(1, 0.5, 0.6), brush(2, 0.1, 0.495)], 0.01)).toEqual([
      brush(1, 0.1, 0.6),
    ]);
  });

  test("a brush inside another merges into it", () => {
    expect(mergeBrushes([brush(2, 0.2, 0.3), brush(1, 0.1, 0.8)], 0)).toEqual([brush(1, 0.1, 0.8)]);
  });

  test("merging leaves its input untouched", () => {
    const input = [brush(1, 0.1, 0.5), brush(2, 0.4, 0.6)];
    mergeBrushes(input, 0);
    expect(input).toEqual([brush(1, 0.1, 0.5), brush(2, 0.4, 0.6)]);
  });
});

describe("clicks on an axis", () => {
  const brushes = [brush(0, 0.1, 0.2), brush(1, 0.4, 0.5), brush(2, 0.7, 0.9)];
  test("a click on a brush removes just that brush", () => {
    expect(brushesAfterClick(brushes, 1)).toEqual([brush(0, 0.1, 0.2), brush(2, 0.7, 0.9)]);
  });

  test("a click on the axis outside its brushes removes them all", () => {
    expect(brushesAfterClick(brushes, null)).toEqual([]);
  });
});

describe("whole-axis brushes", () => {
  test("a brush covering the whole axis, in either direction of drawing, covers it", () => {
    expect(coversWholeAxis({ start: 0, end: 1 })).toBe(true);
    expect(coversWholeAxis(pixelInterval([400, 0], { top: 0, bottom: 400 }))).toBe(true);
    expect(coversWholeAxis({ start: -0, end: 1 - 1e-12 })).toBe(true);
  });

  test("a brush leaving any part of the axis out does not", () => {
    expect(coversWholeAxis(pixelInterval([400, 0], { top: 0, bottom: 399 }))).toBe(false);
    expect(coversWholeAxis({ start: 0.001, end: 1 })).toBe(false);
  });

  test("brushes merging into the whole axis cover it", () => {
    const [merged] = mergeBrushes([brush(0, 0, 0.5), brush(1, 0.5, 1)], 0);
    expect(coversWholeAxis(merged)).toBe(true);
  });
});

describe("saved brushes", () => {
  test("valid saved brushes are accepted, in values or as earlier positions", () => {
    expect(isSavedBrushes({})).toBe(true);
    expect(
      isSavedBrushes({
        lr: [{ min: 1e-4, max: 0.01, include_infnans: false }, [0.5, 1]],
        opt: [{ categories: ["adam", "sgd"] }],
      }),
    ).toBe(true);
    expect(
      isSavedBrushes({
        lr: [
          [0, 0.2],
          [0.5, 1],
        ],
        opt: [],
      }),
    ).toBe(true);
  });

  test("malformed saved brushes are rejected", () => {
    for (const value of [
      null,
      [],
      "lr",
      { lr: [0, 1] },
      { lr: [[0.5, 0.2]] },
      { lr: [[-0.1, 0.2]] },
      { lr: [[0.1, 1.2]] },
      { lr: [[0.1, Number.NaN]] },
      { lr: [[0.1, 0.2, 0.3]] },
      { lr: [["0", 1]] },
      { lr: [{ min: 2, max: 1, include_infnans: false }] },
      { lr: [{ min: 0, max: Number.POSITIVE_INFINITY, include_infnans: false }] },
      { lr: [{ min: 0, max: 1 }] },
      { opt: [{ categories: [1] }] },
    ]) {
      expect(isSavedBrushes(value)).toBe(false);
    }
  });
});

describe("brushes saved in values", () => {
  const numeric = (values: DatapointValue[]) => {
    const scale = create_d3_scale(
      infertypes(
        new PersistentStateInMemory("", {}),
        values.map((value, index) => ({ uid: `${index}`, from_uid: null, x: value })),
      ).x,
    ).range([400, 0]);
    if (scale.kind !== "continuous") {
      throw new Error("Expected a numeric axis");
    }
    return scale;
  };
  const tenths = Array.from({ length: 11 }, (_, i) => i / 10);
  const pixelsOf = (scale: Scale, interval: AxisInterval) =>
    intervalPixels(scale.range(), interval);

  test("a numeric brush saves its values and selects them again on reload", () => {
    const scale = numeric(tenths);
    const saved = savedBrushOf(scale_pixels_range(scale, [80, 240]));
    expect(saved).toEqual({ min: 0.4, max: 0.8, include_infnans: false });
    const [interval] = savedBrushIntervals(scale, saved);
    expect(pixelsOf(scale, interval).top).toBeCloseTo(80);
    expect(pixelsOf(scale, interval).bottom).toBeCloseTo(240);
  });

  test("a numeric brush keeps its values when the data's range changed", () => {
    const saved = { min: 0.4, max: 0.8, include_infnans: false };
    const wider = numeric([...tenths, 2]);
    const [interval] = savedBrushIntervals(wider, saved);
    const span = pixelsOf(wider, interval);
    expect(wider.invert(span.bottom)).toBeCloseTo(0.4);
    expect(wider.invert(span.top)).toBeCloseTo(0.8);
    expect(savedBrushIntervals(numeric([5, 6, 7, 8, 9, 10, 11, 12]), saved)).toEqual([]);
  });

  test("a brush reaching the outlier band covers it again; one on the band alone, its outer half", () => {
    const scale = numeric([...tenths, "nan"]);
    const [through] = savedBrushIntervals(scale, { min: 0.5, max: 1, include_infnans: true });
    expect(pixelsOf(scale, through).top).toBe(0);
    const [band] = savedBrushIntervals(scale, { min: 1.1, max: 1.1, include_infnans: true });
    expect(pixelsOf(scale, band)).toEqual({ top: 0, bottom: 15 });
    const selection = scale_pixels_range(scale, [0, 15]);
    expect(selection.type !== ParamType.CATEGORICAL && selection.include_infnans).toBe(true);
  });

  test("a categorical brush saves its categories and covers each run of them on reload", () => {
    const scale = Object.assign(d3_scale_categorical(["a", "b", "c", "d", "e"]).range([400, 0]), {
      paramType: ParamType.CATEGORICAL,
    });
    expect(savedBrushOf(scale_pixels_range(scale, [90, 210]))).toEqual({ categories: ["c", "d"] });
    const intervals = savedBrushIntervals(scale, { categories: ["e", "b", "a", "gone"] });
    expect(intervals.map((interval) => pixelsOf(scale, interval))).toEqual([
      { top: 292, bottom: 400 },
      { top: 0, bottom: 8 },
    ]);
    for (const interval of intervals) {
      const span = pixelsOf(scale, interval);
      const selected = scale_pixels_range(scale, [span.top, span.bottom]);
      expect(selected.type === ParamType.CATEGORICAL && selected.values.length).toBeGreaterThan(0);
    }
    expect(savedBrushIntervals(scale, { min: 0, max: 1, include_infnans: false })).toEqual([]);
    expect(savedBrushIntervals(numeric(tenths), { categories: ["a"] })).toEqual([]);
  });

  test("saved brushes selecting every value of an axis cover the whole axis on reload", () => {
    const withBand = numeric([...tenths, "nan"]);
    const [everyNumber] = savedBrushIntervals(withBand, { min: 0, max: 1, include_infnans: true });
    expect(coversWholeAxis(everyNumber)).toBe(true);
    const categorical = Object.assign(d3_scale_categorical(["a", "b", "c"]).range([400, 0]), {
      paramType: ParamType.CATEGORICAL,
    });
    const [everyCategory] = savedBrushIntervals(categorical, { categories: ["c", "a", "b"] });
    expect(coversWholeAxis(everyCategory)).toBe(true);
  });

  test("a brush covers the same values after an axis with an outlier band changes length", () => {
    const scale = numeric([...tenths, "nan"]);
    expect(scale.hasOutlierBand).toBe(true);
    const ends = (length: number, { start, end }: AxisInterval): number[] => {
      scale.range([length, 0]);
      return [start, end].map((position) => scale.invert(length * (1 - position)));
    };
    for (const interval of [
      { start: 0, end: 0.7 },
      { start: 0.5, end: 1 },
    ]) {
      const before = ends(350, interval);
      const after = ends(600, resizedInterval(interval, 350, 600));
      expect(after[0]).toBeCloseTo(before[0], 8);
      expect(after[1]).toBeCloseTo(before[1], 8);
    }
    // The band itself keeps its size, and so does a brush's part of it.
    const inBand = resizedInterval({ start: 0.5, end: 1 - 15 / 350 }, 350, 600);
    expect(600 * (1 - inBand.end)).toBeCloseTo(15, 8);
  });

  test("a brush that selects a value saves the values", () => {
    const scale = numeric(tenths);
    const interval = pixelInterval(scale.range(), { top: 80, bottom: 240 });
    expect(savedBrushFor(scale, interval)).toEqual({ min: 0.4, max: 0.8, include_infnans: false });
  });

  test("a brush that selects no value saves its positions, so it reloads in place and still selects nothing", () => {
    const categorical = Object.assign(d3_scale_categorical(["a", "b", "c"]).range([400, 0]), {
      paramType: ParamType.CATEGORICAL,
    });
    const betweenCategories = pixelInterval(categorical.range(), { top: 120, bottom: 150 });
    const nanAxis = numeric([...tenths, "nan"]);
    const highest = nanAxis(1);
    const betweenMaximumAndBand = pixelInterval(nanAxis.range(), {
      top: highest - 4,
      bottom: highest - 1,
    });
    for (const [scale, interval] of [
      [categorical, betweenCategories],
      [nanAxis, betweenMaximumAndBand],
    ] as const) {
      const saved = savedBrushFor(scale, interval);
      expect(saved).toEqual([interval.start, interval.end]);
      expect(isSavedBrushes({ x: [saved] })).toBe(true);
      const selected = scale_pixels_range(scale, [
        intervalPixels(scale.range(), interval).top,
        intervalPixels(scale.range(), interval).bottom,
      ]);
      expect(savedBrushIntervals(scale, savedBrushOf(selected))).toEqual([]);
    }
  });
});

const metrics: TagMetrics = { gap: 3, min: 0, max: 415 };
const TAG = 18;

/** A brush with tags as high as on a vertical axis: one at each edge, or a single one. */
const tagged = (top: number, bottom: number, single = false): TaggedSpan => ({
  top,
  bottom,
  topTag: TAG,
  bottomTag: single ? null : TAG,
});

function tagOf(tags: PlacedTag[], brush: number, edge: "top" | "bottom"): PlacedTag {
  const tag = tags.find((placed) => placed.brush === brush && placed.edge === edge);
  if (tag === undefined) {
    throw new Error(`No ${edge} tag for brush ${brush}`);
  }
  return tag;
}

function expectNoOverlap(tags: PlacedTag[], { min, max }: TagMetrics): void {
  const sorted = tags.map((tag) => tag.center).sort((a, b) => a - b);
  sorted.forEach((center, index) => {
    expect(center - TAG / 2).toBeGreaterThanOrEqual(min - 1e-9);
    expect(center + TAG / 2).toBeLessThanOrEqual(max + 1e-9);
    if (index > 0) {
      expect(center - sorted[index - 1]).toBeGreaterThanOrEqual(TAG - 1e-9);
    }
  });
}

/** A seeded generator, so the random layouts below are the same on every run. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

describe("brush tag placement", () => {
  test("a brush with room around it is tagged outside both edges", () => {
    const tags = placeBrushTags([tagged(100, 200)], metrics);
    expect(tags).toEqual([
      { brush: 0, edge: "top", center: 88, inside: false },
      { brush: 0, edge: "bottom", center: 212, inside: false },
    ]);
  });

  test("a brush covering a single category takes one tag, at its top edge", () => {
    const tags = placeBrushTags([tagged(100, 200, true)], metrics);
    expect(tags).toEqual([{ brush: 0, edge: "top", center: 88, inside: false }]);
  });

  test("an edge at an axis end takes its tag inside", () => {
    const tags = placeBrushTags([tagged(5, 410)], metrics);
    expect(tagOf(tags, 0, "top")).toEqual({ brush: 0, edge: "top", center: 17, inside: true });
    expect(tagOf(tags, 0, "bottom")).toEqual({
      brush: 0,
      edge: "bottom",
      center: 398,
      inside: true,
    });
  });

  test("close neighbors take their facing tags inside; distant ones keep them outside", () => {
    const close = placeBrushTags([tagged(50, 150), tagged(170, 300)], metrics);
    expect(tagOf(close, 0, "bottom").inside).toBe(true);
    expect(tagOf(close, 1, "top").inside).toBe(true);
    expect(tagOf(close, 0, "top").inside).toBe(false);
    expect(tagOf(close, 1, "bottom").inside).toBe(false);
    expect(tagOf(close, 0, "bottom").center).toBe(138);
    expect(tagOf(close, 1, "top").center).toBe(182);

    const distant = placeBrushTags([tagged(50, 150), tagged(200, 300)], metrics);
    expect(distant.every((tag) => !tag.inside)).toBe(true);
  });

  test("the placement does not depend on the order of the brushes", () => {
    const spans = [tagged(200, 230), tagged(20, 60), tagged(240, 380)];
    const forward = placeBrushTags(spans, metrics);
    const backward = placeBrushTags(spans.slice().reverse(), metrics);
    for (const tag of forward) {
      const twin = tagOf(backward, spans.length - 1 - tag.brush, tag.edge);
      expect(twin.center).toBe(tag.center);
      expect(twin.inside).toBe(tag.inside);
    }
  });

  test("tags of brushes too short to hold them are pushed apart, never overlapping", () => {
    const tags = placeBrushTags([tagged(100, 104), tagged(106, 112), tagged(113, 114)], metrics);
    expect(tags).toHaveLength(6);
    expectNoOverlap(tags, metrics);
    // Each brush's top tag stays above its bottom tag, and brushes keep their order.
    expect(tags.map((tag) => `${tag.brush}${tag.edge}`)).toEqual([
      "0top",
      "0bottom",
      "1top",
      "1bottom",
      "2top",
      "2bottom",
    ]);
    expect(tags.map((tag) => tag.center)).toEqual(
      tags.map((tag) => tag.center).sort((a, b) => a - b),
    );
  });

  test("an axis too short for every tag leaves out those of the lowest brushes", () => {
    const short: TagMetrics = { ...metrics, max: 80 };
    const spans = [0, 1, 2, 3, 4].map((index) => tagged(index * 15 + 1, index * 15 + 10));
    const tags = placeBrushTags(spans, short);
    expect(new Set(tags.map((tag) => tag.brush))).toEqual(new Set([0]));
    expectNoOverlap(tags, short);
  });

  test("tags as long as their texts each take only the room they need", () => {
    const spans = [
      { top: 0, bottom: 100, topTag: 20, bottomTag: 120 },
      { top: 260, bottom: 350, topTag: 30, bottomTag: 20 },
    ];
    const tags = placeBrushTags(spans, { gap: 3, min: 0, max: 350 });
    expect(tags).toHaveLength(4);
    tags.slice(1).forEach((tag, index) => {
      const sizes = [20, 120, 30, 20];
      const before = tags[index];
      const room = (sizes[index] + sizes[index + 1]) / 2;
      expect(tag.center - before.center).toBeGreaterThanOrEqual(room);
    });
  });

  test("random layouts never overlap and are reproducible", () => {
    const next = random(7);
    for (let round = 0; round < 300; ++round) {
      const count = 1 + Math.floor(next() * 8);
      const spans = Array.from({ length: count }, () => {
        const a = next() * metrics.max;
        const b = Math.min(metrics.max - 15, a + next() * 60);
        return tagged(Math.min(a, b), Math.max(a, b), next() < 0.3);
      });
      const tags = placeBrushTags(spans, metrics);
      expectNoOverlap(tags, metrics);
      expect(placeBrushTags(spans, metrics)).toEqual(tags);
    }
  });
});

describe("categorical brush tags", () => {
  const categories = ["adam", "adamw", "sgd"];
  const upright = d3_scale_categorical(categories).range([400, 0]);

  test("the top tag names the category drawn highest, whatever the domain order", () => {
    // On an upright axis the first category of the domain is drawn at the bottom.
    expect(categoryTagTexts(["adam", "adamw"], upright)).toEqual({ top: "adamw", bottom: "adam" });
    const inverted = d3_scale_categorical(categories).range([0, 400]);
    expect(categoryTagTexts(["adam", "adamw"], inverted)).toEqual({ top: "adam", bottom: "adamw" });
  });

  test("a brush covering one category, or none, takes a single tag", () => {
    expect(categoryTagTexts(["sgd"], upright)).toEqual({ top: "sgd", bottom: null });
    expect(categoryTagTexts([], upright)).toEqual({ top: "none", bottom: null });
  });
});

describe("brush edges", () => {
  const drawn = (id: number, top: number, bottom: number) => ({ id, top, bottom });

  test("a press just past an edge takes the edge, for a mouse and farther for a finger", () => {
    const brushes = [drawn(1, 100, 200)];
    expect(brushPartAt(brushes, 207, MOUSE_EDGE_REACH)).toEqual({ id: 1, part: "bottom" });
    expect(brushPartAt(brushes, 93, MOUSE_EDGE_REACH)).toEqual({ id: 1, part: "top" });
    expect(brushPartAt(brushes, 210, MOUSE_EDGE_REACH)).toBeNull();
    expect(brushPartAt(brushes, 225, TOUCH_EDGE_REACH)).toEqual({ id: 1, part: "bottom" });
    expect(brushPartAt(brushes, 240, TOUCH_EDGE_REACH)).toBeNull();
    expect(brushPartAt(brushes, 150, TOUCH_EDGE_REACH)).toEqual({ id: 1, part: "move" });
  });

  test("neighbors split the gap between them", () => {
    const brushes = [drawn(1, 100, 200), drawn(2, 220, 300)];
    expect(brushPartAt(brushes, 208, TOUCH_EDGE_REACH)).toEqual({ id: 1, part: "bottom" });
    expect(brushPartAt(brushes, 212, TOUCH_EDGE_REACH)).toEqual({ id: 2, part: "top" });
  });

  test("half of a short brush still moves it", () => {
    const [bands] = edgeBands([drawn(1, 100, 112)], TOUCH_EDGE_REACH);
    expect(bands.top.bottom).toBe(103);
    expect(bands.bottom.top).toBe(109);
    expect(brushPartAt([drawn(1, 100, 112)], 106, TOUCH_EDGE_REACH)).toEqual({
      id: 1,
      part: "move",
    });
  });
});
