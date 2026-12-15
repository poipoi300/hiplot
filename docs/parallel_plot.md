# Parallel Plot

This page documents HiPlot's core Parallel Plot display, rendered by `src/parallel/parallel.tsx`.

## What it shows

Each datapoint is drawn as a polyline across column axes:

- One axis per visible parameter
- One line per filtered datapoint
- Color driven by the active color-by setting

This is the primary surface for slicing and filtering high-dimensional data.

## Core interactions

- **Brush axis ranges**: drag along an empty part of an axis to filter by value
  interval. Dragging on another part of the same axis adds a second brush: an axis keeps
  the rows inside any of its brushes, and the axes combine, so a row is selected when it
  passes every brushed axis. On a categorical axis a brush selects the categories inside it.
- **Move and resize a brush**: drag inside a brush to move it, drag its edge, or
  just past it, to resize it. Brushes that overlap or touch merge into one when you release. A brush
  covering a whole axis filters nothing, so it is removed on release, as are brushes
  that merge into the whole axis.
- **Remove brushes**: click a brush without dragging to remove it. Click
  anywhere else on the axis, outside its brushes, to remove all of that axis's brushes;
  "Clear brushes on this axis" in the axis menu (right-click, or tap the axis title) does the
  same, and **Reset brushes** removes every brush.
- **Range tags**: each brush shows its range in a tag above and below it. A tag moves just
  inside its brush when an axis end or a neighboring brush leaves no room outside.
- **Reorder axes**: drag an axis by its title or its grip.
- **Invert axis**: toggle axis direction from the label/context menu.
- **Hide axis**: remove columns from the display.

### On a phone, and in narrow places

A plot narrower than 640 px stacks its axes: they run from left to right, one
under the other, each with the whole width. An axis that high values top in a
wide plot has them on the right. The page scrolls up and down while a brush is
drawn sideways, so neither is taken for the other. Axes that do not fit in
about three quarters of the screen scroll inside the plot.

The **View** menu over the plot picks vertical or horizontal axes by hand; a
wide plot on a touch screen has two buttons for it in the header. The choice is
saved as `axes` in the page state. Picking the direction the width calls for
goes back to following it. Each direction keeps the height you drag the plot to.

With a finger, whichever way the axes run:

- a drag along an axis brushes, and a swipe across it scrolls;
- a brush edge is taken from up to 28 px away, and the brush's values show
  beside the finger;
- a tap picks a brush, which then shows a cross, and a tap on the cross removes
  it. A tap beside the brushes only lets go of the picked one;
- a tap on an axis title opens the axis menu, and its grip (the dots) moves
  the axis.

All of these interactions feed into HiPlot's shared filtered/selected state, which updates the other displays (XY, Distribution, Table).

## Rendering model

Layout and drawing use one set of coordinates whichever way the axes run: x
across the axes, y along them. Horizontal axes are the vertical picture turned
a quarter clockwise by a CSS transform on the canvases and an SVG transform on
the axes, with their text turned back upright (`src/parallel/axesdirection.ts`),
so renderers, caches and brushes know nothing of the direction.

SVG draws the axes, labels and brushes; canvas layers draw density and exact
highlighted rows. One worker owns the lines canvas from the first frame and
draws both rendering modes on it, showing each finished frame itself, so
drawing never blocks the page and no image travels back to it; browsers
without worker canvases draw on the page. The rendering control selects:

- **Automatic**: exact lines on a GPU at any size. On software or unidentified
  renderers, continuous density above 6,000 filtered rows or after exact frames
  measure slower than 20 frames per second, decided before a large dataset's
  first draw.
- **Continuous density**: count every row into retained adjacent-axis histograms,
  with `max(256, min(1024, ceil(axis height)))` endpoint bins per axis in CSS
  coordinates and a separate missing-endpoint bin. Sparse layers evaluate every
  occupied cell; dense layers integrate a continuous endpoint field. Curved
  density uses pair-local easing. Hover and highlights retain the original,
  unquantized row coordinates, and outer-axis strips use exact endpoints.
  Idle images render at device-pixel resolution. Gesture previews use CSS-pixel
  resolution and can reduce horizontal evaluation on software renderers, then
  refine on release. Every preview includes all rows and their color statistics.
- **Exact lines**: render every original row with WebGL density accumulation,
  or Canvas 2D where WebGL2 is unavailable. On a GPU, brushing one axis sums
  retained blocks of rows and redraws only the rows it changes, so a million
  rows brush in real time. While scrolling, a move by a whole number of canvas
  pixels moves the previous frame's density and draws only the segments that
  reach the exposed columns; the frame after the scroll settles draws every
  row. Axis drags and the first frame still draw every row, as drafts during
  gestures when full frames are slow. Software rasterizers draw every row each
  frame, which is very slow on large data.

Continuous density stays active after a gesture. Both rendering modes default
to **Curved**; **Straight** is a manual choice. Older saved automatic line shapes
load as curved. The rendering and line-shape choices are saved in the URL.
Older saved `"low"` quality settings select continuous density; `"full"` selects
exact lines.

Both rendering modes draw on the same worker from the first frame, at any row
count, and brushing paces them alike: the SVG brush follows the pointer
immediately, and at most once per display frame the brushes' ranges go to a
brush worker, which selects the rows in them and sends the render worker the
32-row words of the selection that changed. The page's frames then name the
selection instead of carrying it, without waiting for the worker, which always
draws the newest state it holds. Selecting runs off the page, so a brush's first
move, which deselects about every row, does not hold up the brush either;
without workers, the page selects. A frame drawn over several worker tasks reaches the
canvas only in its last one, so a partial or blank frame never shows, also
when the plot is resized. Where a browser lacks workers with canvases, the
page draws instead, waiting for its renderer between frames; where the worker
has no WebGL2, the page draws exact lines and shows the continuous images the
worker computes; where no worker can draw on a canvas, continuous density
runs on the page and yields between axis pairs. Gestures other than brushing draft exact lines once two full frames in
a row take more than 50 ms, until a full frame takes under 25 ms. Workers
remain embedded in standalone HTML, with no network requests required.

See `PERFORMANCE.md` for completed-frame measurements and visual tolerances.

## Display configuration

Display-level settings are provided through `exp.display_data(hip.Displays.PARALLEL_PLOT)`.

Common options:

- `order`: explicit column order
- `hide`: columns hidden by default
- `invert`: columns inverted by default
- `categoricalMaximumValues`: auto-hide threshold for very high-cardinality categorical axes

For the full schema, see `docs/plugins_reference.rst`.

## Behavior notes

- Columns with a single effective value can disappear unless you force a range in parameter definitions.
- High-cardinality categorical columns can be hidden automatically by `categoricalMaximumValues`.
- The rows' `uid` is a column like any other (numeric when the uids are numbers, such as a
  trial index), offered in the Columns menu and in the scatter axis pickers. It is not drawn
  as an axis unless `order` lists it or it is shown from the Columns menu.
- A lasso drawn in a scatter plot replaces the selection: it clears the brushes (see
  `docs/scatter_plot.md`).
- Hidden/inverted/order state and the brushes are persisted via persistent state and restored on reload.
- Keep and Exclude save the brushes of an axis as one filter that replays the union of their ranges.
