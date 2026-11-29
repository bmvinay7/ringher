import type { Vec2 } from "./pose";
import { defaultEdgeDistance, type StoredMarks } from "./ring-state";

/** Hit radius of an inactive ring: 0.7 of the finger width, never below 12 screen px. */
export const RING_HIT_WIDTH_SHARE = 0.7;
export const RING_HIT_MIN_SCREEN_PX = 12;

/** Radius of the click target of an inactive ring, photo px. `unit` is photo px per screen px. */
export function ringHitRadius(fingerWidthPx: number, unit: number): number {
  const width = Number.isFinite(fingerWidthPx) && fingerWidthPx > 0 ? fingerWidthPx : 0;
  return Math.max(RING_HIT_WIDTH_SHARE * width, RING_HIT_MIN_SCREEN_PX * unit);
}

/** Dot of a detected hand: the middle of the proximal index segment (base + 0.5 x (joint - base)). */
export function handDotPoint(marks: StoredMarks): Vec2 | null {
  if (!marks.base || !marks.joint) return null;
  return [marks.base[0] + 0.5 * (marks.joint[0] - marks.base[0]), marks.base[1] + 0.5 * (marks.joint[1] - marks.base[1])];
}

/** Finger width of marks: the two edge distances, or the default width when they are not set. */
export function marksFingerWidth(marks: StoredMarks): number | null {
  if (!marks.base || !marks.joint) return null;
  const fallback = defaultEdgeDistance(marks.base, marks.joint);
  return (marks.edgeA ?? fallback) + (marks.edgeB ?? fallback);
}

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared > 1e-9 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * True when a ring already has marks within one finger width of the dot. The
 * distance is measured to the base-to-joint segment of the ring; a ring with
 * only one point placed counts by that point.
 */
export function ringCoversDot(dot: Vec2, dotFingerWidth: number, ring: StoredMarks): boolean {
  const width = Math.max(dotFingerWidth, marksFingerWidth(ring) ?? 0);
  if (ring.base && ring.joint) return distanceToSegment(dot, ring.base, ring.joint) <= width;
  const point = ring.base ?? ring.joint ?? ring.thumb;
  return point ? Math.hypot(dot[0] - point[0], dot[1] - point[1]) <= width : false;
}

export type HandDot = Readonly<{ index: number; point: Vec2; marks: StoredMarks }>;

/**
 * Dots to show: one for each detected hand with a visible index finger, except
 * where an existing ring already has marks within one finger width.
 */
export function visibleHandDots(
  hands: readonly Readonly<{ marks: StoredMarks; indexVisible: boolean }>[],
  rings: readonly StoredMarks[],
): HandDot[] {
  const dots: HandDot[] = [];
  hands.forEach((hand, index) => {
    if (!hand.indexVisible) return;
    const point = handDotPoint(hand.marks);
    const width = marksFingerWidth(hand.marks);
    if (!point || width === null) return;
    if (rings.some((ring) => ringCoversDot(point, width, ring))) return;
    dots.push({ index, marks: hand.marks, point });
  });
  return dots;
}

/** True when the marks have no point at all (a new ring that waits for its marks). */
export function marksEmpty(marks: StoredMarks): boolean {
  return !marks.base && !marks.joint && !marks.thumb;
}

/** True while some marks are placed and some are missing (the user marks by hand). */
export function marksPartial(marks: StoredMarks): boolean {
  return !marksEmpty(marks) && !(marks.base && marks.joint && marks.thumb);
}
