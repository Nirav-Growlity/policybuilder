import { COVER_HEIGHT_MM, COVER_WIDTH_MM } from "@/lib/cover-composition";
import { handleDirection, type Box, type Handle } from "./geometry";

type Axis = "x" | "y";

/** A line across the page at `at` on its axis, drawn from `from` to `to` on the other one. */
export type SnapGuide = { axis: Axis; at: number; from: number; to: number };
/** A measured distance along `axis`, drawn at `at` on the other one. */
export type SnapGap = { axis: Axis; from: number; to: number; at: number };
export type SnapResult = { x: number; y: number; guides: SnapGuide[]; gaps: SnapGap[] };

export type SnapOptions = {
  /** Other layers' upright boxes. */
  others: readonly Box[];
  threshold: number;
  /** Print margin on every side. */
  margin: number;
  /** Grid spacing, when the grid is on. */
  grid?: number;
};

type Span = { start: number; end: number; crossStart: number; crossEnd: number };

const SAME = 0.05;
const pageSize = (axis: Axis) => axis === "x" ? COVER_WIDTH_MM : COVER_HEIGHT_MM;

function spanOf(box: Box, axis: Axis): Span {
  return axis === "x"
    ? { start: box.x, end: box.x + box.width, crossStart: box.y, crossEnd: box.y + box.height }
    : { start: box.y, end: box.y + box.height, crossStart: box.x, crossEnd: box.x + box.width };
}

const shift = (span: Span, by: number): Span => ({ ...span, start: span.start + by, end: span.end + by });
const stops = (span: Span) => [span.start, (span.start + span.end) / 2, span.end];

function pageLines(axis: Axis, { margin, grid }: SnapOptions): number[] {
  const size = pageSize(axis);
  const lines = [0, margin, size / 2, size - margin, size];
  if (grid) for (let at = grid; at < size; at += grid) lines.push(at);
  return lines;
}

/** The smallest move that puts one of `from` on one of `to`. */
function nearest(from: readonly number[], to: readonly number[], threshold: number): number | undefined {
  let best: number | undefined;
  for (const start of from) {
    for (const target of to) {
      const distance = target - start;
      if (Math.abs(distance) <= threshold && (best === undefined || Math.abs(distance) < Math.abs(best) - 1e-6)) best = distance;
    }
  }
  return best;
}

/** Layers beside `moving` on this axis: in the same row or column, and not over it. */
function neighbours(moving: Span, others: readonly Span[]) {
  const beside = others.filter((other) => other.crossStart < moving.crossEnd && moving.crossStart < other.crossEnd);
  const middle = (moving.start + moving.end) / 2;
  const before = beside.filter((other) => other.end <= middle && other.end - moving.start < (moving.end - moving.start) / 2).sort((a, b) => b.end - a.end);
  const after = beside.filter((other) => other.start >= middle && moving.end - other.start < (moving.end - moving.start) / 2).sort((a, b) => a.start - b.start);
  return { before, after };
}

type EqualGap = { start: number; gaps: { from: number; to: number }[] };

/** Places where the space beside the moving layer equals the space between others. */
function equalGaps(moving: Span, others: readonly Span[]): EqualGap[] {
  const size = moving.end - moving.start;
  const { before, after } = neighbours(moving, others);
  const found: EqualGap[] = [];
  const [previous] = before;
  const [next] = after;
  if (previous && next) {
    const gap = (next.start - previous.end - size) / 2;
    if (gap > 0) found.push({ start: previous.end + gap, gaps: [{ from: previous.end, to: previous.end + gap }, { from: next.start - gap, to: next.start }] });
  }
  const beforeThat = previous && before.find((other) => other.end < previous.start);
  if (previous && beforeThat) {
    const gap = previous.start - beforeThat.end;
    found.push({ start: previous.end + gap, gaps: [{ from: beforeThat.end, to: previous.start }, { from: previous.end, to: previous.end + gap }] });
  }
  const afterThat = next && after.find((other) => other.start > next.end);
  if (next && afterThat) {
    const gap = afterThat.start - next.end;
    found.push({ start: next.start - gap - size, gaps: [{ from: next.start - gap, to: next.start }, { from: next.end, to: afterThat.start }] });
  }
  return found;
}

function snapAxis(box: Box, axis: Axis, options: SnapOptions): { by: number; gaps: EqualGap[] } {
  const moving = spanOf(box, axis);
  const others = options.others.map((other) => spanOf(other, axis));
  const line = nearest(stops(moving), [...others.flatMap(stops), ...pageLines(axis, options)], options.threshold);
  const spacing = equalGaps(moving, others);
  const even = nearest([moving.start], spacing.map((gap) => gap.start), options.threshold);
  const by = line === undefined ? even ?? 0 : even !== undefined && Math.abs(even) < Math.abs(line) ? even : line;
  return { by, gaps: spacing.filter((gap) => Math.abs(gap.start - moving.start - by) <= SAME) };
}

/** The lines a box now sits on, and how far away the layer it lines up with is. */
function describe(box: Box, axis: Axis, options: SnapOptions, own: (span: Span) => number[]): { guides: SnapGuide[]; gaps: SnapGap[] } {
  const moving = spanOf(box, axis);
  const others = options.others.map((other) => spanOf(other, axis));
  const guides: SnapGuide[] = [];
  const gaps: SnapGap[] = [];
  const crossSize = pageSize(axis === "x" ? "y" : "x");
  for (const at of own(moving)) {
    if (guides.some((guide) => Math.abs(guide.at - at) <= SAME)) continue;
    const aligned = others.filter((other) => stops(other).some((stop) => Math.abs(stop - at) <= SAME));
    const onPageLine = pageLines(axis, options).some((line) => Math.abs(line - at) <= SAME);
    if (!aligned.length && !onPageLine) continue;
    guides.push(onPageLine
      ? { axis, at, from: 0, to: crossSize }
      : { axis, at, from: Math.min(moving.crossStart, ...aligned.map((span) => span.crossStart)), to: Math.max(moving.crossEnd, ...aligned.map((span) => span.crossEnd)) });
    const distances = aligned
      .map((span) => span.crossEnd <= moving.crossStart ? { from: span.crossEnd, to: moving.crossStart } : { from: moving.crossEnd, to: span.crossStart })
      .filter((gap) => gap.to - gap.from >= 0.5)
      .sort((a, b) => (a.to - a.from) - (b.to - b.from));
    if (distances[0]) gaps.push({ axis: axis === "x" ? "y" : "x", ...distances[0], at });
  }
  return { guides, gaps: gaps.slice(0, 1) };
}

/** Pulls a moving box onto nearby lines and even spacing. */
export function snapMove(box: Box, options: SnapOptions): SnapResult {
  const x = snapAxis(box, "x", options);
  const y = snapAxis(box, "y", options);
  const snapped = { ...box, x: box.x + x.by, y: box.y + y.by };
  const across = describe(snapped, "x", options, stops);
  const down = describe(snapped, "y", options, stops);
  const even = (["x", "y"] as const).flatMap((axis) => {
    const span = shift(spanOf(snapped, axis), 0);
    return (axis === "x" ? x : y).gaps.flatMap((gap) => gap.gaps.map((part) => ({ axis, ...part, at: (span.crossStart + span.crossEnd) / 2 })));
  });
  return { x: x.by, y: y.by, guides: [...across.guides, ...down.guides], gaps: even.length ? even : [...across.gaps, ...down.gaps] };
}

/** Pulls only the edges a resize handle moves. */
export function snapResize(box: Box, handle: Handle, options: SnapOptions): SnapResult {
  const direction = handleDirection(handle);
  const edge = (axis: Axis) => (span: Span) => direction[axis] > 0 ? [span.end] : direction[axis] < 0 ? [span.start] : [];
  const pull = (axis: Axis) => nearest(edge(axis)(spanOf(box, axis)), [...options.others.map((other) => spanOf(other, axis)).flatMap(stops), ...pageLines(axis, options)], options.threshold) ?? 0;
  const x = pull("x");
  const y = pull("y");
  return { x, y, guides: resizeGuides({
    x: box.x + (direction.x < 0 ? x : 0),
    y: box.y + (direction.y < 0 ? y : 0),
    width: box.width + direction.x * x,
    height: box.height + direction.y * y,
  }, handle, options), gaps: [] };
}

/** The guides for the edges of a box whose size is already final. */
export function resizeGuides(box: Box, handle: Handle, options: SnapOptions): SnapGuide[] {
  const direction = handleDirection(handle);
  const edge = (axis: Axis) => (span: Span) => direction[axis] > 0 ? [span.end] : direction[axis] < 0 ? [span.start] : [];
  return [...describe(box, "x", options, edge("x")).guides, ...describe(box, "y", options, edge("y")).guides];
}
