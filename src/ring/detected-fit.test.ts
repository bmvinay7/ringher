import { describe, expect, it } from "vitest";

import { faceCameraRollDeg } from "./detected-fit";
import { DEFAULT_RING_ADJUST, fingerImageFrame, solveRingPose, type FingerMarks } from "./pose";

const CAMERA = { focalMmFf: 50, height: 1131, width: 2000 };
const ADJUST = { ...DEFAULT_RING_ADJUST, ringSizeUs: 9 };

/** Screen centre minus ring centre across the finger, px (+ = +normal). */
function screenAcross(marks: FingerMarks, rollDeg: number): number {
  const pose = solveRingPose(marks, { ...ADJUST, rollDeg }, CAMERA);
  const { normal } = fingerImageFrame(marks);
  const d = [pose.projected.screenCentre[0] - pose.stationPx[0], pose.projected.screenCentre[1] - pose.stationPx[1]];
  return d[0] * normal[0] + d[1] * normal[1];
}

// The open hand of the 3-panel sheet, refined marks: far left of the image centre.
const LEFT: FingerMarks = { base: [258.1, 489.6], edgeA: 39.3, edgeB: 39.3, joint: [245.3, 300.9], thumb: [143.9, 402.6] };

describe("faceCameraRollDeg", () => {
  it("brings the screen of an off-centre finger back over the finger centre", () => {
    const before = screenAcross(LEFT, 0);
    expect(Math.abs(before)).toBeGreaterThan(12);
    const roll = faceCameraRollDeg(LEFT, ADJUST, CAMERA);
    expect(Math.abs(roll)).toBeGreaterThan(5);
    expect(Math.abs(screenAcross(LEFT, roll))).toBeLessThan(2);
  });

  it("is about zero for a finger at the image centre", () => {
    const centre: FingerMarks = { base: [1000, 660], edgeA: 30, edgeB: 30, joint: [1000, 470], thumb: [900, 565] };
    expect(Math.abs(faceCameraRollDeg(centre, ADJUST, CAMERA))).toBeLessThan(0.5);
  });

  it("does the same with the toggle flipped and the thumb on the other side", () => {
    const other: FingerMarks = { ...LEFT, flipToggle: true, thumb: [360, 400] };
    const roll = faceCameraRollDeg(other, ADJUST, CAMERA);
    expect(Math.abs(screenAcross(other, roll))).toBeLessThan(2);
  });
});
