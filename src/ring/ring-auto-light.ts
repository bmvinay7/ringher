import { angleFromImageVector } from "./ring-look";

export type LightEstimate = Readonly<{
  keyAngleDeg: number;
  keyHeightDeg: number;
  keyWarmth: number;
}>;

const GRID = 96;
/** Blue over red of light skin under a neutral light, linear values. */
const NEUTRAL_SKIN_BLUE_OVER_RED = 0.5;

const toLinear = (value: number): number => {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/**
 * Estimates the key light from the skin near the ring. This is an estimate,
 * not a measurement.
 * - Angle: direction of the brightness slope of the skin (a plane fit of the
 *   log brightness, with more weight near the ring). The light is on the
 *   bright side.
 * - Height: a small slope means a light near the camera, a large slope means a
 *   grazing light.
 * - Warmth: colour of the brightest skin pixels against skin under a neutral light.
 */
export function estimateLightFromPhoto(
  image: HTMLImageElement | ImageBitmap,
  stationPx: readonly [number, number],
  fingerWidthPx: number,
  _fingerAxisDeg: number,
): LightEstimate | null {
  const half = Math.max(24, fingerWidthPx * 3.5);
  const surface = new OffscreenCanvas(GRID, GRID);
  const context = surface.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, stationPx[0] - half, stationPx[1] - half, half * 2, half * 2, 0, 0, GRID, GRID);
  const data = context.getImageData(0, 0, GRID, GRID).data;
  const pxPerCell = (half * 2) / GRID;
  const count = GRID * GRID;
  const red = new Float32Array(count);
  const green = new Float32Array(count);
  const blue = new Float32Array(count);
  const luma = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    red[index] = toLinear(data[index * 4]);
    green[index] = toLinear(data[index * 4 + 1]);
    blue[index] = toLinear(data[index * 4 + 2]);
    luma[index] = 0.2126 * red[index] + 0.7152 * green[index] + 0.0722 * blue[index];
  }

  // Skin reference: the finger at the station.
  const centre = (GRID - 1) / 2;
  const referenceRadius = Math.max(1.5, (fingerWidthPx * 0.3) / pxPerCell);
  let refR = 0;
  let refG = 0;
  let refB = 0;
  let refCount = 0;
  for (let y = 0; y < GRID; y += 1) {
    for (let x = 0; x < GRID; x += 1) {
      if (Math.hypot(x - centre, y - centre) > referenceRadius) continue;
      const index = y * GRID + x;
      refR += red[index];
      refG += green[index];
      refB += blue[index];
      refCount += 1;
    }
  }
  if (!refCount) return null;
  const refSum = Math.max(1e-6, refR + refG + refB);
  const refChroma = [refR / refSum, refG / refSum] as const;
  const refLuma = (0.2126 * refR + 0.7152 * refG + 0.0722 * refB) / refCount;

  // Skin pixels: a chromaticity near the reference, not black, not clipped.
  const skin: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const sum = red[index] + green[index] + blue[index];
    if (sum < 1e-4) continue;
    const dr = red[index] / sum - refChroma[0];
    const dg = green[index] / sum - refChroma[1];
    if (Math.hypot(dr, dg) > 0.05) continue;
    if (luma[index] < refLuma * 0.15 || luma[index] > 0.97) continue;
    skin.push(index);
  }
  if (skin.length < 40) return null;

  // Weighted plane fit of log brightness: L = a + gx x + gy y (cells).
  const sigma = (fingerWidthPx * 1.6) / pxPerCell;
  let sw = 0, sx = 0, sy = 0, sl = 0, sxx = 0, sxy = 0, syy = 0, sxl = 0, syl = 0;
  for (const index of skin) {
    const x = (index % GRID) - centre;
    const y = Math.floor(index / GRID) - centre;
    const w = Math.exp(-(x * x + y * y) / (2 * sigma * sigma));
    const l = Math.log(Math.max(1e-4, luma[index]));
    sw += w; sx += w * x; sy += w * y; sl += w * l;
    sxx += w * x * x; sxy += w * x * y; syy += w * y * y; sxl += w * x * l; syl += w * y * l;
  }
  const mx = sx / sw;
  const my = sy / sw;
  const ml = sl / sw;
  const cxx = sxx / sw - mx * mx;
  const cxy = sxy / sw - mx * my;
  const cyy = syy / sw - my * my;
  const cxl = sxl / sw - mx * ml;
  const cyl = syl / sw - my * ml;
  const det = cxx * cyy - cxy * cxy;
  if (Math.abs(det) < 1e-9) return null;
  const gx = (cxl * cyy - cyl * cxy) / det;
  const gy = (cyl * cxx - cxl * cxy) / det;
  const slope = Math.hypot(gx, gy);
  // Brightness ratio across one finger width.
  const ratio = Math.exp((slope * fingerWidthPx) / pxPerCell);
  const keyAngleDeg = slope < 1e-5 ? 0 : Math.round(angleFromImageVector(gx, gy));
  const keyHeightDeg = Math.round(Math.min(80, Math.max(10, 90 - 80 * Math.min(1, (ratio - 1) / 0.6))));

  // Warmth from the brightest tenth of the skin.
  const sorted = [...skin].sort((a, b) => luma[b] - luma[a]);
  const top = sorted.slice(0, Math.max(8, Math.floor(sorted.length / 10)));
  let topR = 0;
  let topB = 0;
  for (const index of top) {
    topR += red[index];
    topB += blue[index];
  }
  const lightBlueOverRed = topB / Math.max(1e-6, topR) / NEUTRAL_SKIN_BLUE_OVER_RED;
  const warmth =
    lightBlueOverRed <= 1 ? (1 - lightBlueOverRed) / 0.571 : -(lightBlueOverRed - 1) / 0.8;
  const keyWarmth = Math.round(Math.min(1, Math.max(-1, warmth)) * 100) / 100;
  return { keyAngleDeg, keyHeightDeg, keyWarmth };
}
