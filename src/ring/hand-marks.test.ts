import { describe, expect, it } from "vitest";

import { landmarkBox, marksFromLandmarks, thumbSideOf } from "./hand-marks";
import { checkMarks } from "./marks-check";
import { DEFAULT_RING_ADJUST, solveRingPose, type Vec2, type Vec3 } from "./pose";
import { defaultEdgeDistance, toFingerMarks, type StoredMarks } from "./ring-state";

const W = 1000;
const H = 1000;
const CAMERA = { focalMmFf: 50, height: H, width: W };

/** Back of an open right hand, fingers up, thumb on the image left. */
const OPEN: Vec2[] = [
  [500, 900],
  [430, 850], [380, 780], [350, 720], [330, 670],
  [440, 600], [430, 480], [425, 410], [420, 350],
  [500, 590], [500, 460], [500, 385], [500, 320],
  [560, 600], [565, 480], [568, 410], [570, 355],
  [615, 625], [625, 530], [630, 475], [635, 430],
];

const mirror = (points: readonly Vec2[]): Vec2[] => points.map(([x, y]) => [W - x, y]);

function rotate(points: readonly Vec2[], deg: number): Vec2[] {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return points.map(([x, y]) => {
    const dx = x - W / 2;
    const dy = y - H / 2;
    return [W / 2 + dx * c - dy * s, H / 2 + dx * s + dy * c];
  });
}

/** Flat world landmarks (metres) from image points: camera-aligned, z = 0. */
const flatWorld = (points: readonly Vec2[]): Vec3[] => points.map(([x, y]) => [x / 5000, y / 5000, 0]);

function solve(marks: StoredMarks) {
  const finger = toFingerMarks(marks, false);
  expect(finger).not.toBeNull();
  return solveRingPose(finger!, DEFAULT_RING_ADJUST, CAMERA);
}

/** checkMarks with the default edges set explicitly, so the thumb and axis checks run. */
function checkWithDefaultEdges(marks: StoredMarks) {
  const edge = defaultEdgeDistance(marks.base!, marks.joint!);
  return checkMarks({ ...marks, edgeA: edge, edgeB: edge, station: DEFAULT_RING_ADJUST.station });
}

describe("marksFromLandmarks", () => {
  it("maps base to index MCP (5) and joint to index PIP (6) on an open hand", () => {
    const r = marksFromLandmarks(OPEN, { height: H, width: W });
    expect(r.marks.base).toEqual([440, 600]);
    expect(r.marks.joint).toEqual([430, 480]);
    expect(r.marks.edgeA).toBeNull();
    expect(r.marks.edgeB).toBeNull();
    expect(r.indexVisible).toBe(true);
    expect(r.indexState).toBe("ok");
    expect(r.thumbSideConfidence).toBeGreaterThan(0.6);
  });

  it("puts the thumb mark and the toggle on the thumb side (open hand, thumb left)", () => {
    const { marks } = marksFromLandmarks(OPEN, { height: H, width: W });
    expect(marks.thumb![0]).toBeLessThan(marks.base![0] - 20);
    const pose = solve(marks);
    expect(pose.toggleDirImg[0]).toBeLessThan(-0.9);
    expect(pose.thumbDirImg[0]).toBeLessThan(-0.9);
    expect(checkWithDefaultEdges(marks)).toEqual({});
    expect(checkMarks({ ...marks, station: 0.5 })).toEqual({});
  });

  it("follows the thumb on a mirrored hand (thumb right)", () => {
    const { marks } = marksFromLandmarks(mirror(OPEN), { height: H, width: W });
    expect(marks.base).toEqual([560, 600]);
    expect(marks.thumb![0]).toBeGreaterThan(marks.base![0] + 20);
    const pose = solve(marks);
    expect(pose.toggleDirImg[0]).toBeGreaterThan(0.9);
    expect(checkWithDefaultEdges(marks)).toEqual({});
  });

  it.each([45, 90, 135, 180, -120])("rotates the toggle side with the hand (%i degrees)", (deg) => {
    const ref = solve(marksFromLandmarks(OPEN).marks).toggleDirImg;
    const a = (deg * Math.PI) / 180;
    const expected: Vec2 = [ref[0] * Math.cos(a) - ref[1] * Math.sin(a), ref[0] * Math.sin(a) + ref[1] * Math.cos(a)];
    const { marks, indexVisible } = marksFromLandmarks(rotate(OPEN, deg), { height: H, width: W });
    const pose = solve(marks);
    expect(pose.toggleDirImg[0] * expected[0] + pose.toggleDirImg[1] * expected[1]).toBeGreaterThan(0.99);
    expect(indexVisible).toBe(true);
    expect(checkWithDefaultEdges(marks)).toEqual({});
  });

  it("keeps the thumb side from the knuckles when the thumb tip crosses the index axis", () => {
    const pinch = OPEN.map((p) => [...p] as [number, number]);
    pinch[3] = [450, 640];
    pinch[4] = [470, 560];
    const side = thumbSideOf(pinch);
    const { marks } = marksFromLandmarks(pinch);
    expect(side.side).toBe(thumbSideOf(OPEN).side);
    expect(marks.thumb![0]).toBeLessThan(marks.base![0]);
  });

  it("falls back to the thumb landmarks when the knuckle line is seen end-on", () => {
    const side = OPEN.map((p) => [...p] as [number, number]);
    side[9] = [442, 596];
    side[13] = [443, 598];
    side[17] = [444, 602];
    const result = thumbSideOf(side);
    expect(result.side).toBe(thumbSideOf(OPEN).side);
    expect(result.confidence).toBeLessThanOrEqual(0.4);
  });

  it("keeps a bent index visible when the tip does not fold back (chin pose)", () => {
    const world = flatWorld(OPEN);
    const add = (p: Vec3, d: Vec3, s: number): Vec3 => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
    // Proximal up, then 60 and 60 degrees of bend sideways: 120 in all, tip still far from the wrist.
    world[6] = add(world[5], [0, -1, 0], 0.04);
    world[7] = add(world[6], [Math.sin(Math.PI / 3), -Math.cos(Math.PI / 3), 0], 0.025);
    world[8] = add(world[7], [Math.sin((2 * Math.PI) / 3), -Math.cos((2 * Math.PI) / 3), 0], 0.02);
    const r = marksFromLandmarks(OPEN, { world });
    expect(r.curlDeg).toBeGreaterThan(110);
    expect(r.indexVisible).toBe(true);
  });

  it("keeps the thumb mark inside the photo near an edge, still on the thumb side", () => {
    const shifted: Vec2[] = OPEN.map(([x, y]) => [x - 400, y]);
    const { marks } = marksFromLandmarks(shifted, { height: H, width: W });
    expect(marks.thumb![0]).toBeGreaterThanOrEqual(0);
    expect(marks.thumb![0]).toBeLessThan(marks.base![0]);
    expect(solve(marks).toggleDirImg[0]).toBeLessThan(-0.9);
  });

  it("reports a fist as not visible (world landmarks)", () => {
    // Index in the y-z plane: proximal toward the camera, middle and distal folded back.
    const dir = (deg: number): Vec3 => {
      const a = (deg * Math.PI) / 180;
      return [0, -Math.cos(a), -Math.sin(a)];
    };
    const world = flatWorld(OPEN);
    const w5 = world[5];
    const add = (p: Vec3, d: Vec3, s: number): Vec3 => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
    world[6] = add(w5, dir(70), 0.04);
    world[7] = add(world[6], dir(170), 0.025);
    world[8] = add(world[7], dir(240), 0.02);
    const fist2d: Vec2[] = OPEN.map((p) => [...p] as [number, number]);
    fist2d[6] = [438, 560];
    fist2d[7] = [438, 610];
    fist2d[8] = [440, 650];
    const r = marksFromLandmarks(fist2d, { world });
    expect(r.indexState).toBe("curled");
    expect(r.indexVisible).toBe(false);
  });

  it("reports a fist as not visible from 2D landmarks alone", () => {
    const fist: Vec2[] = OPEN.map((p) => [...p] as [number, number]);
    fist[6] = [430, 520];
    fist[7] = [455, 590];
    fist[8] = [450, 660];
    const r = marksFromLandmarks(fist);
    expect(r.indexState).toBe("curled");
    expect(r.indexVisible).toBe(false);
  });

  it("keeps a straight finger visible with flat world landmarks", () => {
    const r = marksFromLandmarks(OPEN, { world: flatWorld(OPEN) });
    expect(r.indexVisible).toBe(true);
    expect(r.curlDeg).toBeLessThan(20);
  });

  it("reports a straight finger that points at the camera as end-on", () => {
    const world = flatWorld(OPEN);
    const w5 = world[5];
    const d: Vec3 = [0, -Math.cos((80 * Math.PI) / 180), -Math.sin((80 * Math.PI) / 180)];
    world[6] = [w5[0] + d[0] * 0.04, w5[1] + d[1] * 0.04, w5[2] + d[2] * 0.04];
    world[7] = [world[6][0] + d[0] * 0.025, world[6][1] + d[1] * 0.025, world[6][2] + d[2] * 0.025];
    world[8] = [world[7][0] + d[0] * 0.02, world[7][1] + d[1] * 0.02, world[7][2] + d[2] * 0.02];
    const r = marksFromLandmarks(OPEN, { world });
    expect(r.indexState).toBe("end-on");
    expect(r.indexVisible).toBe(false);
  });

  it("sets measured edges only on request and only with world landmarks", () => {
    expect(marksFromLandmarks(OPEN, { edges: "measured" }).marks.edgeA).toBeNull();
    const r = marksFromLandmarks(OPEN, { edges: "measured", world: flatWorld(OPEN) });
    // Flat hand: measured width equals the default width.
    expect(r.marks.edgeA).toBeCloseTo(defaultEdgeDistance(r.marks.base!, r.marks.joint!), 0);
    expect(r.marks.edgeA).toBe(r.marks.edgeB);
  });

  it("rejects a short landmark list", () => {
    expect(() => marksFromLandmarks(OPEN.slice(0, 20))).toThrow();
  });
});

describe("landmarkBox", () => {
  it("pads and clamps to the photo", () => {
    const box = landmarkBox(OPEN, W, H);
    expect(box.x).toBeLessThan(330);
    expect(box.y).toBeLessThan(320);
    expect(box.x + box.w).toBeGreaterThan(635);
    expect(box.y + box.h).toBeLessThanOrEqual(H);
  });
});
