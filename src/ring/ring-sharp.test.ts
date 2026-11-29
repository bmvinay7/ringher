import { describe, expect, it } from "vitest";

import {
  baseHoleClipPath,
  baseLayerScale,
  BASE_LAYER_MAX_EDGE,
  DETAIL_LAYER_MAX_EDGE,
  detailLayerPlan,
  matchEdgeBlurPx,
  rectContains,
} from "./ring-sharp";

describe("matchEdgeBlurPx", () => {
  it("keeps native export, PNG 2x and 100 % on a 2x display unchanged", () => {
    expect(matchEdgeBlurPx(0.5, 1)).toBe(0.5);
    expect(matchEdgeBlurPx(0.5, 2)).toBe(1);
  });
  it("stops growing above 2 output px for each photo px (zoomed view)", () => {
    expect(matchEdgeBlurPx(0.5, 8)).toBe(1);
    expect(matchEdgeBlurPx(0.5, 4)).toBe(1);
  });
  it("is 0 for no softness or a bad scale", () => {
    expect(matchEdgeBlurPx(0, 4)).toBe(0);
    expect(matchEdgeBlurPx(0.5, 0)).toBe(0);
  });
});

describe("baseLayerScale", () => {
  const rect = { height: 548, width: 548, x: 229, y: 517 };
  it("follows the wanted device px when the layer fits", () => {
    expect(baseLayerScale(rect, 4)).toBe(4);
  });
  it("caps the layer edge", () => {
    expect(baseLayerScale(rect, 8)).toBeCloseTo(BASE_LAYER_MAX_EDGE / 548, 6);
  });
  it("is never below 1 device px for each photo px unless the cap needs it", () => {
    expect(baseLayerScale(rect, 0.3)).toBe(1);
  });
});

describe("detailLayerPlan", () => {
  const rect = { height: 1400, width: 1400, x: 1000, y: 800 };
  it("is null when the base layer has enough pixels", () => {
    expect(detailLayerPlan(rect, { height: 900, width: 1600, x: 0, y: 0 }, 2, 2)).toBeNull();
  });
  it("is null when the ring is not on screen", () => {
    expect(detailLayerPlan(rect, { height: 100, width: 100, x: 0, y: 0 }, 8, 2)).toBeNull();
  });
  it("covers the visible part at the full device scale, in the edge limit", () => {
    // 400 % on a 2x display: 8 device px for each photo px, a 1500 x 900 css viewport.
    const visible = { height: 112.5, width: 187.5, x: 1500, y: 1300 };
    const plan = detailLayerPlan(rect, visible, 8, baseLayerScale(rect, 8));
    expect(plan).not.toBeNull();
    expect(plan!.pixelScale).toBe(8);
    expect(Math.max(plan!.region.width, plan!.region.height) * plan!.pixelScale).toBeLessThanOrEqual(DETAIL_LAYER_MAX_EDGE);
    expect(rectContains(plan!.region, visible)).toBe(true);
    expect(rectContains(rect, plan!.region)).toBe(true);
    expect(Number.isInteger(plan!.region.x) && Number.isInteger(plan!.region.width)).toBe(true);
  });
  it("lowers the scale only when the visible part alone is too large", () => {
    const visible = { height: 600, width: 1000, x: 1100, y: 900 };
    const plan = detailLayerPlan(rect, visible, 8, 2);
    expect(plan!.pixelScale).toBeCloseTo(DETAIL_LAYER_MAX_EDGE / 1000, 6);
    expect(plan!.region).toEqual(visible);
  });
});

describe("baseHoleClipPath", () => {
  const base = { height: 100, width: 200, x: 0, y: 0 };
  it("is none without a hole", () => {
    expect(baseHoleClipPath(base, null)).toBe("none");
    expect(baseHoleClipPath(base, { height: 10, width: 10, x: 500, y: 500 })).toBe("none");
  });
  it("cuts the hole in percent of the base layer", () => {
    expect(baseHoleClipPath(base, { height: 50, width: 100, x: 50, y: 25 })).toBe(
      "polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, 25.0000% 25.0000%, 75.0000% 25.0000%, 75.0000% 75.0000%, 25.0000% 75.0000%, 25.0000% 25.0000%)",
    );
  });
});
