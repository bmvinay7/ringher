/**
 * Ring sizes, US 6 to 12. A different size changes the band only: the screen
 * module (head) keeps its size and rides on the bigger or smaller band. The
 * ring model has the inner diameter RING_FRAME.innerDiameterMm.
 *
 * The same rule runs in pipeline/scripts/build_render.py (ring_shift_mm), so
 * the live preview and the Blender final render match.
 */
import type { Vec3 } from "./pose";
import { RING_FRAME } from "./ring-model";

export const RING_SIZES_US = [6, 7, 8, 9, 10, 11, 12] as const;
export const DEFAULT_RING_SIZE_US = 9;
export const CAD_INNER_DIAMETER_MM: number = RING_FRAME.innerDiameterMm;
/** Hole centre of the ring frame, mm (hole axis X). */
const CENTRE: Vec3 = RING_FRAME.holeCentreMm;
/** Head and band zones, degrees from the screen side (+Z) around the hole axis. */
const HEAD_END_DEG: number = RING_FRAME.headEndDeg;
const BAND_START_DEG: number = RING_FRAME.bandStartDeg;

/** US ring size to inner diameter, mm (the standard US scale). */
export function innerDiameterForUs(size: number): number {
  return 11.63 + 0.8128 * size;
}

/** How far the band moves outward (positive) or inward from the CAD, mm. */
export function ringShiftMm(size: number): number {
  return (innerDiameterForUs(size) - CAD_INNER_DIAMETER_MM) / 2;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Moves one CAD point (ring frame, mm) for a band shift. The head moves along
 * +Z without a change in shape; the band moves along its radius; between the
 * two the move blends smoothly.
 */
export function deformRingPoint(p: Vec3, shift: number): Vec3 {
  if (shift === 0) return p;
  const y = p[1] - CENTRE[1];
  const z = p[2] - CENTRE[2];
  const r = Math.hypot(y, z);
  if (r < 1e-6) return p;
  const angle = (Math.atan2(Math.abs(y), z) * 180) / Math.PI;
  const band = smoothstep(HEAD_END_DEG, BAND_START_DEG, angle);
  const dy = (y / r) * shift * band;
  const dz = (z / r) * shift * band + shift * (1 - band);
  return [p[0], p[1] + dy, p[2] + dz];
}
