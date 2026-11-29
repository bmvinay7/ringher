import { describe, expect, it } from "vitest";

import { refineFingerMarks, regionSampler, type PixelSampler } from "./finger-edges";
import { checkMarks } from "./marks-check";
import { fingerImageFrame, type Vec2 } from "./pose";
import type { StoredMarks } from "./ring-state";

type Rgb = readonly [number, number, number];
const SKIN: Rgb = [213, 162, 140];
const GREY: Rgb = [189, 191, 195];

type Band = Readonly<{ from: Vec2; to: Vec2; half: number; colour: Rgb }>;

/**
 * A synthetic photo: bands (fingers) painted in order over a background, with
 * a one-pixel soft edge and a little noise.
 */
function scene(bands: readonly Band[], background: Rgb, noise = 3): PixelSampler {
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  return (x, y) => {
    if (x < 0 || y < 0 || x > 1000 || y > 1000) return null;
    let c: number[] = [...background];
    for (const band of bands) {
      const { dir, normal, length } = fingerImageFrame({ base: band.from, joint: band.to });
      const dx = x - band.from[0];
      const dy = y - band.from[1];
      const along = dx * dir[0] + dy * dir[1];
      const across = Math.abs(dx * normal[0] + dy * normal[1]);
      if (along < -40 || along > length + 40) continue;
      const cover = Math.min(1, Math.max(0, band.half - across + 0.5));
      c = c.map((v, i) => v * (1 - cover) + band.colour[i] * cover);
    }
    return [c[0] + noise * rand(), c[1] + noise * rand(), c[2] + noise * rand()];
  };
}

const marksFor = (base: Vec2, joint: Vec2, thumbSide: 1 | -1): StoredMarks => {
  const { normal } = fingerImageFrame({ base, joint });
  const mid: Vec2 = [(base[0] + joint[0]) / 2, (base[1] + joint[1]) / 2];
  return { base, edgeA: null, edgeB: null, joint, thumb: [mid[0] + normal[0] * thumbSide * 120, mid[1] + normal[1] * thumbSide * 120] };
};

/** Signed distance of `p` from the line through a band's axis (+normal side positive). */
function offsetFromAxis(p: Vec2, from: Vec2, to: Vec2): number {
  const { normal } = fingerImageFrame({ base: from, joint: to });
  return (p[0] - from[0]) * normal[0] + (p[1] - from[1]) * normal[1];
}

function thumbSign(marks: StoredMarks): number {
  const { normal } = fingerImageFrame({ base: marks.base!, joint: marks.joint! });
  const mid = [(marks.base![0] + marks.joint![0]) / 2, (marks.base![1] + marks.joint![1]) / 2];
  return Math.sign((marks.thumb![0] - mid[0]) * normal[0] + (marks.thumb![1] - mid[1]) * normal[1]);
}

describe("refineFingerMarks", () => {
  it("moves an off-centre axis onto a straight finger and measures its width", () => {
    // Finger: vertical, centre x = 500, half width 38 px, segment 400 to 600.
    const finger: Band = { colour: SKIN, from: [500, 600], half: 38, to: [500, 400] };
    const sample = scene([finger], GREY);
    // Detected axis 9 px toward -x (thumb side), default half width 48.
    const input = marksFor([491, 600], [491, 400], 1);
    const r = refineFingerMarks(input, sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(true);
    expect(r.reason).toBe("ok");
    expect(Math.abs(r.marks.base![0] - 500)).toBeLessThan(1.5);
    expect(Math.abs(r.marks.joint![0] - 500)).toBeLessThan(1.5);
    expect(r.marks.edgeA).toBeCloseTo(38, 0);
    expect(r.marks.edgeB).toBeCloseTo(38, 0);
    expect(r.widthRatio).toBeCloseTo(38 / 48, 1);
    expect(thumbSign(r.marks)).toBe(thumbSign(input));
    expect(checkMarks({ ...r.marks, station: 0.5 })).toEqual({});
  });

  it("follows a tilted finger and turns the axis onto it", () => {
    const from: Vec2 = [400, 650];
    const to: Vec2 = [560, 420];
    const finger: Band = { colour: SKIN, from, half: 55, to };
    const sample = scene([finger], [70, 80, 95]);
    // Detected axis: base 8 px off on one side, joint 4 px off on the other, so the axis is turned too.
    const { normal } = fingerImageFrame({ base: from, joint: to });
    const input = marksFor(
      [from[0] + normal[0] * 8, from[1] + normal[1] * 8],
      [to[0] - normal[0] * 4, to[1] - normal[1] * 4],
      -1,
    );
    const r = refineFingerMarks(input, sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(true);
    expect(Math.abs(offsetFromAxis(r.marks.base!, from, to))).toBeLessThan(2);
    expect(Math.abs(offsetFromAxis(r.marks.joint!, from, to))).toBeLessThan(2);
    expect(r.marks.edgeA!).toBeGreaterThan(53);
    expect(r.marks.edgeA!).toBeLessThan(57);
    expect(thumbSign(r.marks)).toBe(thumbSign(input));
  });

  it("uses only lines with two edges when the next finger touches near the base", () => {
    // Index finger, a gap of 12 px to the middle finger, and the palm that closes the gap on the lower part.
    const index: Band = { colour: SKIN, from: [500, 600], half: 38, to: [500, 400] };
    const middle: Band = { colour: [205, 158, 138], from: [590, 520], half: 40, to: [592, 300] };
    // The palm fills the lower part of the segment on the middle finger side.
    const palm: Band = { colour: SKIN, from: [560, 700], half: 60, to: [560, 560] };
    const sample = scene([palm, middle, index], GREY);
    const input = marksFor([494, 600], [494, 400], -1);
    const r = refineFingerMarks(input, sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(true);
    expect(r.goodLines).toBeLessThan(11);
    expect(Math.abs(r.marks.base![0] - 500)).toBeLessThan(2);
    expect(Math.abs(r.marks.joint![0] - 500)).toBeLessThan(2);
    expect(Math.abs(r.marks.edgeA! - 38)).toBeLessThan(2);
  });

  it("finds the outline, not the soft shading on the sides of the finger", () => {
    // Skin darkens toward the sides over the outer 40% (as a round finger in soft light), then grey.
    const sample: PixelSampler = (x, y) => {
      if (x < 0 || y < 0 || x > 1000 || y > 1000) return null;
      const across = Math.abs(x - 500);
      if (across > 38 || y < 360 || y > 640) return [...GREY];
      const shade = Math.max(0, (across - 0.6 * 38) / (0.4 * 38));
      return [SKIN[0] - 40 * shade, SKIN[1] - 45 * shade, SKIN[2] - 45 * shade];
    };
    const r = refineFingerMarks(marksFor([493, 600], [493, 400], 1), sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(true);
    expect(Math.abs(r.marks.edgeA! - 38)).toBeLessThan(1.5);
    expect(Math.abs(r.marks.base![0] - 500)).toBeLessThan(1);
  });

  it("drops lines that meet another outline beside the finger (a thumb)", () => {
    const index: Band = { colour: SKIN, from: [500, 600], half: 38, to: [500, 400] };
    // A thumb crosses the -x side of the lower lines: its far outline is not the finger edge.
    const thumb: Band = { colour: [200, 150, 128], from: [380, 640], half: 30, to: [470, 540] };
    const sample = scene([thumb, index], GREY);
    const r = refineFingerMarks(marksFor([506, 600], [506, 400], -1), sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(true);
    expect(Math.abs(r.marks.base![0] - 500)).toBeLessThan(1.5);
    expect(Math.abs(r.marks.edgeA! - 38)).toBeLessThan(1.5);
  });

  it("keeps the marks when the background is as light as the skin (low contrast)", () => {
    const finger: Band = { colour: SKIN, from: [500, 600], half: 38, to: [500, 400] };
    const sample = scene([finger], [206, 160, 142]);
    const input = marksFor([491, 600], [491, 400], 1);
    const r = refineFingerMarks(input, sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(false);
    expect(r.reason).toBe("few-lines");
    expect(r.marks).toBe(input);
  });

  it("keeps the marks when the measured width is far from the default", () => {
    // A very thin band (half 12) against a default half width of 48.
    const finger: Band = { colour: SKIN, from: [500, 600], half: 12, to: [500, 400] };
    const sample = scene([finger], GREY);
    const input = marksFor([500, 600], [500, 400], 1);
    const r = refineFingerMarks(input, sample, { height: 1000, width: 1000 });
    expect(r.refined).toBe(false);
    expect(r.marks).toBe(input);
  });

  it("keeps marks without a thumb point", () => {
    const sample = scene([], GREY);
    const input: StoredMarks = { base: [1, 1], edgeA: null, edgeB: null, joint: [1, 50], thumb: null };
    expect(refineFingerMarks(input, sample).reason).toBe("incomplete-marks");
  });
});

describe("regionSampler", () => {
  it("maps photo px into a scaled region", () => {
    // 4 x 2 region of photo px (10..18, 20..24) drawn at scale 0.5: left half red, right half blue.
    const w = 4;
    const h = 2;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4;
        data[i] = x < 2 ? 255 : 0;
        data[i + 2] = x < 2 ? 0 : 255;
        data[i + 3] = 255;
      }
    }
    const s = regionSampler({ data, height: h, width: w }, 10, 20, 0.5);
    expect(s(11, 21)).toEqual([255, 0, 0]);
    expect(s(17, 23)).toEqual([0, 0, 255]);
    expect(s(0, 0)).toBeNull();
  });
});
