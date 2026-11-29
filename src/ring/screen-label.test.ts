import { describe, expect, it } from "vitest";

import { DEFAULT_SCREEN_LABEL, labelCornersMm, labelUvAt, SCREEN_CANVAS_MM } from "./screen-label";

const canvasAspect = (SCREEN_CANVAS_MM.x[1] - SCREEN_CANVAS_MM.x[0]) / (SCREEN_CANVAS_MM.y[1] - SCREEN_CANVAS_MM.y[0]);

describe("screen label", () => {
  it("fills the canvas at the defaults", () => {
    const [tl, , br] = labelCornersMm(DEFAULT_SCREEN_LABEL, canvasAspect);
    expect(tl[0]).toBeCloseTo(SCREEN_CANVAS_MM.x[0], 6);
    expect(tl[1]).toBeCloseTo(SCREEN_CANVAS_MM.y[1], 6);
    expect(br[0]).toBeCloseTo(SCREEN_CANVAS_MM.x[1], 6);
    expect(br[1]).toBeCloseTo(SCREEN_CANVAS_MM.y[0], 6);
  });
  it("maps corners to image corners, also when turned and moved", () => {
    const t = { ...DEFAULT_SCREEN_LABEL, offsetX: 0.1, offsetY: -0.05, rotationDeg: 30, scale: 0.6 };
    const [tl, tr, br, bl] = labelCornersMm(t, 1.5);
    const near = (p: readonly [number, number]) => [p[0] * 0.999 + labelCentre(t)[0] * 0.001, p[1] * 0.999 + labelCentre(t)[1] * 0.001] as const;
    expect(labelUvAt(near(tl), t, 1.5)?.map((x) => Math.round(x))).toEqual([0, 0]);
    expect(labelUvAt(near(tr), t, 1.5)?.map((x) => Math.round(x))).toEqual([1, 0]);
    expect(labelUvAt(near(br), t, 1.5)?.map((x) => Math.round(x))).toEqual([1, 1]);
    expect(labelUvAt(near(bl), t, 1.5)?.map((x) => Math.round(x))).toEqual([0, 1]);
  });
});

function labelCentre(t: typeof DEFAULT_SCREEN_LABEL): [number, number] {
  const w = SCREEN_CANVAS_MM.x[1] - SCREEN_CANVAS_MM.x[0];
  const h = SCREEN_CANVAS_MM.y[1] - SCREEN_CANVAS_MM.y[0];
  return [(SCREEN_CANVAS_MM.x[0] + SCREEN_CANVAS_MM.x[1]) / 2 + t.offsetX * w, (SCREEN_CANVAS_MM.y[0] + SCREEN_CANVAS_MM.y[1]) / 2 + t.offsetY * h];
}
