import { describe, expect, it } from "vitest";

import {
  handDotPoint,
  marksEmpty,
  marksFingerWidth,
  marksPartial,
  ringCoversDot,
  ringHitRadius,
  visibleHandDots,
} from "./ring-hit-rules";
import { EMPTY_MARKS, type StoredMarks } from "./ring-state";

const finger = (x: number, y: number, edge: number | null = null): StoredMarks => ({
  base: [x, y],
  edgeA: edge,
  edgeB: edge,
  joint: [x, y - 100],
  thumb: [x - 60, y - 50],
});

describe("ring hit radius", () => {
  it("is 0.7 of the finger width", () => {
    expect(ringHitRadius(100, 0.5)).toBeCloseTo(70);
  });
  it("keeps 12 screen px when the finger is small on screen", () => {
    expect(ringHitRadius(10, 2)).toBe(24);
    expect(ringHitRadius(Number.NaN, 1)).toBe(12);
  });
});

describe("hand dots", () => {
  it("sit in the middle of the proximal index segment", () => {
    expect(handDotPoint(finger(200, 400))).toEqual([200, 350]);
    expect(handDotPoint(EMPTY_MARKS)).toBeNull();
  });

  it("use the edge distances or the default width", () => {
    expect(marksFingerWidth(finger(0, 0, 20))).toBe(40);
    expect(marksFingerWidth(finger(0, 0))).toBeCloseTo(48);
  });

  it("hide when a ring has marks within one finger width", () => {
    const dot: [number, number] = [200, 350];
    expect(ringCoversDot(dot, 48, finger(200, 400))).toBe(true);
    expect(ringCoversDot(dot, 48, finger(240, 400))).toBe(true);
    expect(ringCoversDot(dot, 48, finger(260, 400))).toBe(false);
    expect(ringCoversDot(dot, 48, EMPTY_MARKS)).toBe(false);
    // A ring with only the base placed counts by that point.
    expect(ringCoversDot(dot, 48, { ...EMPTY_MARKS, base: [210, 360] })).toBe(true);
  });

  it("show for each visible index finger without a ring", () => {
    const hands = [
      { indexVisible: true, marks: finger(100, 400) },
      { indexVisible: false, marks: finger(500, 400) },
      { indexVisible: true, marks: finger(900, 400) },
    ];
    const dots = visibleHandDots(hands, [finger(905, 395), EMPTY_MARKS]);
    expect(dots.map((dot) => dot.index)).toEqual([0]);
    expect(visibleHandDots(hands, []).map((dot) => dot.index)).toEqual([0, 2]);
  });

  it("know an empty ring and a ring marked by hand", () => {
    expect(marksEmpty(EMPTY_MARKS)).toBe(true);
    expect(marksEmpty({ ...EMPTY_MARKS, thumb: [1, 1] })).toBe(false);
    expect(marksPartial(EMPTY_MARKS)).toBe(false);
    expect(marksPartial({ ...EMPTY_MARKS, base: [1, 1] })).toBe(true);
    expect(marksPartial(finger(1, 1))).toBe(false);
  });
});
