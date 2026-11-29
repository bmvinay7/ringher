import { describe, expect, it } from "vitest";

import {
  DEFAULT_RING_ADJUST,
  fingerImageFrame,
  RING_INNER_DIAMETER_MM,
  solveRingPose,
  type CameraSpec,
  type FingerMarks,
  type Vec2,
} from "./pose";

const camera: CameraSpec = { focalMmFf: 50, height: 900, width: 1600 };

describe("solveRingPose geometry", () => {
  const marks: FingerMarks = { base: [800, 600], edgeA: 30, edgeB: 30, joint: [800, 400], thumb: [900, 500] };

  it("puts the hole centre on the station between the finger edges", () => {
    const pose = solveRingPose(marks, DEFAULT_RING_ADJUST, camera);
    expect(pose.stationPx[0]).toBeCloseTo(800, 6);
    expect(pose.stationPx[1]).toBeCloseTo(500, 6);
    expect(pose.projected.holeCentre[0]).toBeCloseTo(800, 4);
    expect(pose.projected.holeCentre[1]).toBeCloseTo(500, 4);
  });

  it("scales the ring model so its inner diameter is sizeFactor x the finger width", () => {
    const pose = solveRingPose(marks, DEFAULT_RING_ADJUST, camera);
    expect(pose.innerDiameterMm).toBeCloseTo(RING_INNER_DIAMETER_MM, 9);
    expect(pose.pxPerMm).toBeCloseTo((60 * DEFAULT_RING_ADJUST.sizeFactor) / RING_INNER_DIAMETER_MM, 9);
    expect(pose.depthMm).toBeCloseTo(pose.focalPx / pose.pxPerMm, 6);
  });

  it("keeps the hole axis along the finger and the screen toward the camera", () => {
    const pose = solveRingPose(marks, DEFAULT_RING_ADJUST, camera);
    // ring X (first column) is along the image finger axis (vertical here)
    expect(Math.abs(pose.matrix[1])).toBeCloseTo(1, 6);
    expect(pose.matrix[10]).toBeGreaterThan(0.99);
  });

  it("uses the US size for the inner diameter", () => {
    const pose = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, ringSizeUs: 10 }, camera);
    expect(pose.innerDiameterMm).toBeCloseTo(11.63 + 0.8128 * 10, 9);
  });
});

describe("solveRingPose invariants", () => {
  const marks: FingerMarks = {
    base: [800, 600],
    edgeA: 30,
    edgeB: 30,
    joint: [820, 480],
    thumb: [700, 540],
  };

  it("keeps the toggle on the thumb side for every finger direction", () => {
    for (let angle = 0; angle < 360; angle += 15) {
      const a = (angle * Math.PI) / 180;
      const rotated: FingerMarks = { ...marks, joint: [800 + Math.cos(a) * 120, 600 + Math.sin(a) * 120] };
      for (const thumbSide of [1, -1]) {
        const { normal } = fingerImageFrame(rotated);
        const mid: Vec2 = [(rotated.base[0] + rotated.joint[0]) / 2, (rotated.base[1] + rotated.joint[1]) / 2];
        const withThumb: FingerMarks = {
          ...rotated,
          thumb: [mid[0] + normal[0] * 90 * thumbSide, mid[1] + normal[1] * 90 * thumbSide],
        };
        const pose = solveRingPose(withThumb, DEFAULT_RING_ADJUST, camera);
        const toToggle = [pose.projected.toggle[0] - pose.projected.holeCentre[0], pose.projected.toggle[1] - pose.projected.holeCentre[1]];
        expect(toToggle[0] * normal[0] * thumbSide + toToggle[1] * normal[1] * thumbSide).toBeGreaterThan(0);
        expect(pose.matrix[10]).toBeGreaterThan(0.99); // screen faces the camera
      }
    }
  });

  it("size changes scale only: the centre stays on the station", () => {
    const small = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, sizeFactor: 0.7 }, camera);
    const large = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, sizeFactor: 1.1 }, camera);
    expect(small.projected.holeCentre[0]).toBeCloseTo(large.projected.holeCentre[0], 6);
    expect(small.projected.holeCentre[1]).toBeCloseTo(large.projected.holeCentre[1], 6);
    expect(large.pxPerMm / small.pxPerMm).toBeCloseTo(1.1 / 0.7, 9);
  });

  it("rotations do not move the hole centre", () => {
    const flat = solveRingPose(marks, DEFAULT_RING_ADJUST, camera);
    const turned = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, rollDeg: 20, tiltDeg: -15, twistDeg: 10 }, camera);
    expect(turned.projected.holeCentre[0]).toBeCloseTo(flat.projected.holeCentre[0], 6);
    expect(turned.projected.holeCentre[1]).toBeCloseTo(flat.projected.holeCentre[1], 6);
  });

  it("the edge handles centre the ring between the finger edges", () => {
    const pose = solveRingPose({ ...marks, edgeA: 40, edgeB: 20 }, DEFAULT_RING_ADJUST, camera);
    const { normal } = fingerImageFrame(marks);
    expect(pose.fingerWidthPx).toBe(60);
    expect(pose.stationPx[0]).toBeCloseTo(810 + normal[0] * 10, 6);
    expect(pose.stationPx[1]).toBeCloseTo(540 + normal[1] * 10, 6);
  });

  it("flip toggle moves the toggle to the other side", () => {
    const pose = solveRingPose({ ...marks, flipToggle: true }, DEFAULT_RING_ADJUST, camera);
    const toToggle = [pose.projected.toggle[0] - pose.projected.holeCentre[0], pose.projected.toggle[1] - pose.projected.holeCentre[1]];
    expect(toToggle[0] * pose.thumbDirImg[0] + toToggle[1] * pose.thumbDirImg[1]).toBeLessThan(0);
  });
});

describe("anglesForRotation", () => {
  it("gives back tilt, roll and twist", async () => {
    const { anglesForRotation, solveRingPose, DEFAULT_RING_ADJUST } = await import("./pose");
    const marks = { base: [800, 450], edgeA: 28, edgeB: 28, joint: [800, 560], thumb: [900, 505] } as const;
    const camera = { focalMmFf: 50, height: 900, width: 1600 };
    for (const [tiltDeg, rollDeg, twistDeg] of [[0, 0, 0], [20, -35, 70], [-60, 50, -150], [120, 10, 30]]) {
      const pose = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, rollDeg, tiltDeg, twistDeg }, camera);
      const a = anglesForRotation(pose, pose.rotation);
      expect(a.tiltDeg).toBeCloseTo(tiltDeg, 6);
      expect(a.rollDeg).toBeCloseTo(rollDeg, 6);
      expect(a.twistDeg).toBeCloseTo(twistDeg, 6);
    }
  });
});

describe("anglesForRotation near", () => {
  it("keeps roll past 90 degrees instead of jumping tilt and twist", async () => {
    const { anglesForRotation, solveRingPose, DEFAULT_RING_ADJUST } = await import("./pose");
    const marks = { base: [800, 450], edgeA: 28, edgeB: 28, joint: [800, 560], thumb: [900, 505] } as const;
    const camera = { focalMmFf: 50, height: 900, width: 1600 };
    const pose = solveRingPose(marks, { ...DEFAULT_RING_ADJUST, rollDeg: 120 }, camera);
    const a = anglesForRotation(pose, pose.rotation, { rollDeg: 85, tiltDeg: 0, twistDeg: 0 });
    expect(a.rollDeg).toBeCloseTo(120, 6);
    expect(a.tiltDeg).toBeCloseTo(0, 6);
    expect(a.twistDeg).toBeCloseTo(0, 6);
  });
});
