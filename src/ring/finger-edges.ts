/**
 * Finger edge refinement for detected marks. Pure pixel maths, no DOM, so the
 * tests can feed synthetic images.
 *
 * Hand landmarks put the index MCP (base) and PIP (joint) near the finger
 * axis, but not on it: on an open hand seen from the back the MCP sits a few
 * pixels toward the thumb, and the default width (0.24 of the segment per
 * side) does not follow the real finger. This module scans lines across the
 * proximal segment, finds the two finger edges on each line (skin against the
 * background), and moves base and joint onto the measured centre line with the
 * measured half width.
 *
 * Only lines with an edge on both sides count. A line where the finger runs
 * into the hand, into the next finger or into other skin has no clear edge on
 * one side and is skipped. When too few lines are good, or the measured width
 * is far from the default, the marks stay as they are.
 */

import { thumbMarkPoint } from "./hand-marks";
import { checkMarks } from "./marks-check";
import { fingerImageFrame, type Vec2 } from "./pose";
import { defaultEdgeDistance, type StoredMarks } from "./ring-state";

/** RGB 0..255 at a photo pixel, or null outside the image. */
export type PixelSampler = (x: number, y: number) => readonly [number, number, number] | null;

export type FingerEdgeOptions = Readonly<{
  /** Photo size, px: the thumb mark stays inside it. */
  width?: number;
  height?: number;
}>;

export type FingerEdgeReason =
  | "ok"
  | "incomplete-marks"
  | "few-lines"
  | "unsteady"
  | "width-out-of-range"
  | "check-failed";

export type FingerEdgeResult = Readonly<{
  /** Refined marks, or the input marks when `refined` is false. */
  marks: StoredMarks;
  refined: boolean;
  reason: FingerEdgeReason;
  /** Good lines / scanned lines, 0..1. */
  confidence: number;
  /** Scan lines with both edges found. */
  goodLines: number;
  lines: number;
  /** Measured centre minus the input axis at the middle of the segment, along +normal, px (null without a measure). */
  centreShiftPx: number | null;
  /** Measured half width / default half width (null without a measure). */
  widthRatio: number | null;
  /** Measured half width, px (null without a measure). */
  halfWidthPx: number | null;
  /** Edge points found on each scan line (photo px), for overlays: both sides or one. */
  edgePoints: readonly Readonly<{ point: Vec2; used: boolean }>[];
}>;

/** Scan lines between these parts of base to joint. */
export const SCAN_FROM = 0.25;
export const SCAN_TO = 0.75;
export const SCAN_LINES = 11;
/** Search reach on each side of the axis, in default edge distances. */
export const SEARCH_REACH = 2;
/** An edge closer to the axis than this part of the default edge distance is a mark on the skin, not an edge. */
export const MIN_EDGE_FRACTION = 0.3;
/**
 * Good lines needed: at least this many, and at least MIN_GOOD_SHARE of the lines.
 * Real photos: 4 of 11 lines (pointing hand, apple, blue top) gave a wider or
 * worse ring than the landmarks; 8 of 11 (open hand, side view) gave a better one.
 */
export const MIN_GOOD_LINES = 5;
export const MIN_GOOD_SHARE = 0.3;
/** Measured width / default width must stay inside this range, or the marks stay. */
export const WIDTH_RATIO_RANGE: readonly [number, number] = [0.6, 1.6];
/** Colour distance from the skin above which a pixel is not finger skin (RGB units), at the least. */
export const MIN_SKIN_THRESHOLD = 24;
/** The weakest colour step that counts as an edge (RGB distance across two samples). */
export const MIN_EDGE_STEP = 20;
/** An edge peak must reach this part of the strongest step on its side of the line. */
export const EDGE_PEAK_SHARE = 0.45;
/** An edge point farther than this part of the default edge distance from its side line is off the edge. */
export const EDGE_LINE_TOLERANCE = 0.07;
/** A side line may change its distance from the axis by at most this part of the default edge distance over the segment. */
export const MAX_EDGE_SLOPE = 0.5;
/** Lines whose centres spread more than this part of the half width (median absolute deviation) are unsteady. */
const MAX_CENTRE_SPREAD = 0.25;
/** The fitted centre line may turn the axis at most this much (part of the half width per segment). */
const MAX_SLOPE_PER_HALF_WIDTH = 0.6;

const round1 = (v: number): number => Math.round(v * 10) / 10;

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function colourDistance(a: readonly number[], b: readonly number[]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

type Rgb = readonly [number, number, number];

function meanColour(profile: readonly (Rgb | null)[], from: number, to: number): Rgb | null {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = Math.max(0, from); i <= Math.min(profile.length - 1, to); i += 1) {
    const c = profile[i];
    if (!c) return null;
    r += c[0];
    g += c[1];
    b += c[2];
    n += 1;
  }
  return n ? [r / n, g / n, b / n] : null;
}

/**
 * The finger edge on one side of a scan line. `profile` holds the colours from
 * the axis outward, one sample per `step` px. The edge is the first strong
 * colour step: a local peak of the colour change that reaches EDGE_PEAK_SHARE
 * of the strongest step on this side and at least MIN_EDGE_STEP, with the
 * colours beyond it (over `hold` samples) at least `threshold` away from the
 * colours before it. The soft shading on the side of the finger changes slowly
 * and makes no such peak. Returns the distance from the axis, px, or null when
 * the skin runs on (the hand, a touching finger) or the image ends.
 */
function findEdge(profile: readonly (Rgb | null)[], step: number, start: number, threshold: number, hold: number): number | null {
  const n = profile.length;
  const grad: number[] = new Array(n).fill(0);
  for (let i = Math.max(1, start); i < n - 1; i += 1) {
    const a = profile[i - 1];
    const b = profile[i + 1];
    if (!a || !b) break;
    grad[i] = colourDistance(a, b);
  }
  const strongest = Math.max(0, ...grad);
  if (strongest < MIN_EDGE_STEP) return null;
  for (let i = Math.max(1, start); i < n - 1 - hold; i += 1) {
    if (!profile[i + 1]) return null;
    const g = grad[i];
    if (g < MIN_EDGE_STEP || g < EDGE_PEAK_SHARE * strongest) continue;
    // Climb to the top of this peak.
    let peak = i;
    while (peak + 1 < n - 1 && grad[peak + 1] > grad[peak]) peak += 1;
    const inner = meanColour(profile, peak - hold, peak - 1);
    const outer = meanColour(profile, peak + 1, peak + hold);
    if (inner && outer && colourDistance(inner, outer) > threshold) {
      // Sub-sample peak position (parabola through the three samples).
      const l = grad[peak - 1] ?? grad[peak];
      const r = grad[peak + 1] ?? grad[peak];
      const den = l - 2 * grad[peak] + r;
      const offset = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
      return (peak + offset) * step;
    }
    i = peak;
  }
  return null;
}

/**
 * Inliers of the best straight line v = v0 + v1 t through the points (every
 * pair is tried; the line with the most points within `tolerance` wins, then
 * the smaller error). Lines steeper than `maxSlope` are not tried.
 */
export function straightInliers(ts: readonly number[], vs: readonly number[], tolerance: number, maxSlope: number): boolean[] {
  const n = ts.length;
  let best: boolean[] = new Array(n).fill(false);
  let bestCount = 0;
  let bestError = Infinity;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (ts[j] === ts[i]) continue;
      const slope = (vs[j] - vs[i]) / (ts[j] - ts[i]);
      if (Math.abs(slope) > maxSlope) continue;
      const v0 = vs[i] - slope * ts[i];
      let count = 0;
      let error = 0;
      const mask = ts.map((t, k) => {
        const r = Math.abs(vs[k] - (v0 + slope * t));
        const inside = r <= tolerance;
        if (inside) {
          count += 1;
          error += r;
        }
        return inside;
      });
      if (count > bestCount || (count === bestCount && error < bestError)) {
        best = mask;
        bestCount = count;
        bestError = error;
      }
    }
  }
  return best;
}

type LineMeasure = { t: number; a: number; b: number };

/** Refines detected marks from the photo pixels. Marks without base, joint and thumb come back unchanged. */
export function refineFingerMarks(
  marks: StoredMarks,
  sample: PixelSampler,
  options: FingerEdgeOptions = {},
): FingerEdgeResult {
  const points: { point: Vec2; used: boolean }[] = [];
  const unchanged = (reason: FingerEdgeReason, extra: Partial<FingerEdgeResult> = {}): FingerEdgeResult => ({
    centreShiftPx: null,
    confidence: 0,
    goodLines: 0,
    halfWidthPx: null,
    edgePoints: points,
    lines: SCAN_LINES,
    marks,
    reason,
    refined: false,
    widthRatio: null,
    ...extra,
  });
  const { base, joint, thumb } = marks;
  if (!base || !joint || !thumb) return unchanged("incomplete-marks");

  const { dir, normal, length } = fingerImageFrame({ base, joint });
  const e0 = defaultEdgeDistance(base, joint);
  const at = (t: number, s: number): Vec2 => [
    base[0] + dir[0] * t * length + normal[0] * s,
    base[1] + dir[1] * t * length + normal[1] * s,
  ];

  // Skin colour: median of samples near the axis in the middle of the segment.
  const skinR: number[] = [];
  const skinG: number[] = [];
  const skinB: number[] = [];
  for (let i = 0; i <= 6; i += 1) {
    for (const s of [-0.25, 0, 0.25]) {
      const c = sample(...at(0.3 + (0.4 * i) / 6, s * e0));
      if (!c) continue;
      skinR.push(c[0]);
      skinG.push(c[1]);
      skinB.push(c[2]);
    }
  }
  if (skinR.length < 5) return unchanged("few-lines");
  const skin = [median(skinR), median(skinG), median(skinB)];
  const spread = median(skinR.map((_, i) => colourDistance([skinR[i], skinG[i], skinB[i]], skin)));
  const threshold = Math.max(MIN_SKIN_THRESHOLD, 3 * spread);

  // Scan lines across the segment.
  const step = Math.max(0.5, e0 / 40);
  const count = Math.ceil((SEARCH_REACH * e0) / step);
  const start = Math.max(1, Math.floor((MIN_EDGE_FRACTION * e0) / step));
  const hold = Math.max(2, Math.round((0.12 * e0) / step));
  const measures: LineMeasure[] = [];
  for (let k = 0; k < SCAN_LINES; k += 1) {
    const t = SCAN_FROM + ((SCAN_TO - SCAN_FROM) * k) / (SCAN_LINES - 1);
    const side = (sign: 1 | -1): (Rgb | null)[] => {
      const out: (Rgb | null)[] = [];
      for (let i = 0; i <= count; i += 1) out.push(sample(...at(t, sign * i * step)));
      return out;
    };
    const a = findEdge(side(1), step, start, threshold, hold);
    const b = findEdge(side(-1), step, start, threshold, hold);
    if (a !== null) points.push({ point: at(t, a), used: b !== null });
    if (b !== null) points.push({ point: at(t, -b), used: a !== null });
    if (a !== null && b !== null) measures.push({ a, b, t });
  }

  const needed = Math.max(MIN_GOOD_LINES, Math.ceil(MIN_GOOD_SHARE * SCAN_LINES));
  if (measures.length < needed) {
    return unchanged("few-lines", { confidence: measures.length / SCAN_LINES, goodLines: measures.length });
  }
  // Each finger edge is close to a straight line along the segment. Keep the
  // lines whose two edges both sit on the best straight line of their side: a
  // line that meets the thumb outline, a knuckle or the next finger drops out.
  const tolerance = Math.max(1.5, EDGE_LINE_TOLERANCE * e0);
  const maxSlope = MAX_EDGE_SLOPE * e0;
  const onA = straightInliers(measures.map((m) => m.t), measures.map((m) => m.a), tolerance, maxSlope);
  const onB = straightInliers(measures.map((m) => m.t), measures.map((m) => m.b), tolerance, maxSlope);
  const good = measures.filter((_, i) => onA[i] && onB[i]);
  const kept = new Set(good.map((m) => m.t));
  points.length = 0;
  for (const m of measures) {
    points.push({ point: at(m.t, m.a), used: kept.has(m.t) });
    points.push({ point: at(m.t, -m.b), used: kept.has(m.t) });
  }
  const confidence = Math.round((good.length / SCAN_LINES) * 100) / 100;
  if (good.length < needed) return unchanged("few-lines", { confidence, goodLines: good.length });

  const half = median(good.map((m) => (m.a + m.b) / 2));
  const centres = good.map((m) => (m.a - m.b) / 2);
  const cMed = median(centres);
  const cSpread = median(centres.map((c) => Math.abs(c - cMed)));
  const widthRatio = Math.round((half / e0) * 100) / 100;
  const measured = { confidence, goodLines: good.length, halfWidthPx: round1(half), widthRatio };
  if (cSpread > MAX_CENTRE_SPREAD * half) return unchanged("unsteady", { ...measured, centreShiftPx: round1(cMed) });
  if (widthRatio < WIDTH_RATIO_RANGE[0] || widthRatio > WIDTH_RATIO_RANGE[1]) {
    return unchanged("width-out-of-range", { ...measured, centreShiftPx: round1(cMed) });
  }

  // Centre line c(t) = c0 + c1 t by least squares; a steep fit falls back to a shift.
  let c0 = cMed;
  let c1 = 0;
  if (good.length >= 3) {
    const n = good.length;
    const mt = good.reduce((s, m) => s + m.t, 0) / n;
    const mc = centres.reduce((s, c) => s + c, 0) / n;
    let num = 0;
    let den = 0;
    good.forEach((m, i) => {
      num += (m.t - mt) * (centres[i] - mc);
      den += (m.t - mt) ** 2;
    });
    const slope = den > 0 ? num / den : 0;
    if (Math.abs(slope) <= MAX_SLOPE_PER_HALF_WIDTH * half) {
      c1 = slope;
      c0 = mc - slope * mt;
    }
  }
  const newBase: Vec2 = [round1(base[0] + normal[0] * c0), round1(base[1] + normal[1] * c0)];
  const newJoint: Vec2 = [round1(joint[0] + normal[0] * (c0 + c1)), round1(joint[1] + normal[1] * (c0 + c1))];

  // The thumb stays on the same side of the axis.
  const station: Vec2 = [(base[0] + joint[0]) / 2, (base[1] + joint[1]) / 2];
  const thumbSide: 1 | -1 =
    (thumb[0] - station[0]) * normal[0] + (thumb[1] - station[1]) * normal[1] >= 0 ? 1 : -1;
  const { normal: newNormal } = fingerImageFrame({ base: newBase, joint: newJoint });
  // The new axis turns by a few degrees at most, so its normal points the same way.
  const side: 1 | -1 = newNormal[0] * normal[0] + newNormal[1] * normal[1] >= 0 ? thumbSide : thumbSide === 1 ? -1 : 1;
  const edge = round1(half);
  const refined: StoredMarks = {
    base: newBase,
    edgeA: edge,
    edgeB: edge,
    joint: newJoint,
    thumb: thumbMarkPoint(newBase, newJoint, side, edge, options.width, options.height),
  };
  const check = checkMarks({ ...refined, station: 0.5 });
  if (Object.keys(check).length > 0) return unchanged("check-failed", { ...measured, centreShiftPx: round1(cMed) });

  return {
    centreShiftPx: round1(c0 + c1 * 0.5),
    confidence,
    edgePoints: points,
    goodLines: good.length,
    halfWidthPx: round1(half),
    lines: SCAN_LINES,
    marks: refined,
    reason: "ok",
    refined: true,
    widthRatio,
  };
}

/** A sampler over RGBA pixels of a region drawn at `scale` (region px per photo px), bilinear. */
export function regionSampler(
  data: Readonly<{ data: ArrayLike<number>; width: number; height: number }>,
  originX: number,
  originY: number,
  scale: number,
): PixelSampler {
  const { width, height } = data;
  const px = data.data;
  return (x, y) => {
    const u = (x - originX) * scale - 0.5;
    const v = (y - originY) * scale - 0.5;
    if (u < 0 || v < 0 || u > width - 1 || v > height - 1) return null;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const x1 = Math.min(width - 1, x0 + 1);
    const y1 = Math.min(height - 1, y0 + 1);
    const fx = u - x0;
    const fy = v - y0;
    const out: [number, number, number] = [0, 0, 0];
    for (let c = 0; c < 3; c += 1) {
      const p00 = px[(y0 * width + x0) * 4 + c];
      const p10 = px[(y0 * width + x1) * 4 + c];
      const p01 = px[(y1 * width + x0) * 4 + c];
      const p11 = px[(y1 * width + x1) * 4 + c];
      out[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
    }
    return out;
  };
}
