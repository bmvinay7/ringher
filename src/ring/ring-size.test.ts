import { describe, expect, it } from "vitest";

import { RING_FRAME } from "./ring-model";
import { deformRingPoint, innerDiameterForUs, ringShiftMm } from "./ring-size";

const [cx, cy, cz] = RING_FRAME.holeCentreMm;

describe("ring size", () => {
  it("uses the US scale", () => {
    expect(innerDiameterForUs(6)).toBeCloseTo(16.51, 2);
    expect(innerDiameterForUs(12)).toBeCloseTo(21.38, 2);
  });
  it("moves the head straight up and the band along its radius", () => {
    const shift = ringShiftMm(12);
    // A head point (screen side, +Z): only z changes, by the shift.
    expect(deformRingPoint([cx + 2, cy + 3, cz + 12], shift)).toEqual([cx + 2, cy + 3, cz + 12 + shift]);
    // A band point on the side-marker side (-Y): moves outward along -Y.
    const q = deformRingPoint([cx, cy - 11, cz], shift);
    expect(q[1]).toBeCloseTo(cy - 11 - shift, 6);
    expect(q[2]).toBeCloseTo(cz, 6);
  });
});
