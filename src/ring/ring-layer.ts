import type { CameraSpec, FingerMarks, RingAdjust, RingPose } from "./pose";
import { fingerImageFrame } from "./pose";
import { recallPhoto } from "./photo-cache";
import { deriveLook } from "./ring-look";
import { RingRenderer, type RingRect } from "./ring-renderer";
import type { RingLook } from "./ring-state";
import { matchEdgeBlurPx } from "./ring-sharp";

export type RingLayerParams = Readonly<{
  adjust: RingAdjust;
  camera: CameraSpec;
  look: RingLook;
  marks: FingerMarks;
  /** Runtime resource reference of the photo, for the grain measurement. */
  photoRef?: string;
  pose: RingPose;
  /** Ring id: the renderer keeps the environment and holdout of each ring (several rings in one photo). */
  cacheId?: string;
}>;

/** Largest distance of any ring part from the hole centre, millimetres. */
const RING_REACH_MM = 25;
/** Largest WebGL edge. Larger requests lower the supersampling, not the output. */
const MAX_RENDER_EDGE = 4096;

function shadowReachPx(params: RingLayerParams): number {
  return (params.pose.fingerWidthPx * params.look.shadowReachPct) / 100;
}

/** Region of the photo that the ring and its shadow can touch, photo px. */
export function getRingLayerRect(params: RingLayerParams): RingRect {
  const [cx, cy] = params.pose.projected.holeCentre;
  const half = Math.ceil(RING_REACH_MM * params.pose.pxPerMm * 1.1 + shadowReachPx(params) * 3 + 4);
  return {
    height: half * 2,
    width: half * 2,
    x: Math.round(cx) - half,
    y: Math.round(cy) - half,
  };
}

export type RingSurface = HTMLCanvasElement | OffscreenCanvas;
type RingContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

let silhouette: OffscreenCanvas | null = null;
let shadow: OffscreenCanvas | null = null;
let accum: OffscreenCanvas | null = null;

/** Part of the shadow strength that the real key light shadow gets. The rest is the soft contact shadow. */
const SHADOW_3D_SHARE = 0.28;

/** Halton (2, 3) sub-pixel offsets in -0.5..0.5, frame 0 is the pixel centre. */
function halton(index: number, base: number): number {
  let result = 0;
  let fraction = 1 / base;
  let i = index;
  while (i > 0) {
    result += fraction * (i % base);
    i = Math.floor(i / base);
    fraction /= base;
  }
  return result;
}

export function jitterOffset(index: number): readonly [number, number] {
  if (index === 0) return [0, 0];
  return [halton(index, 2) - 0.5, halton(index, 3) - 0.5];
}
let half: OffscreenCanvas | null = null;
let matched: OffscreenCanvas | null = null;
let crisp: OffscreenCanvas | null = null;
let noisePlus: OffscreenCanvas | null = null;
let noiseMinus: OffscreenCanvas | null = null;
let noiseKey = "";
const grainSigmas = new Map<string, number>();

/**
 * Grain of the photo: standard deviation of a smooth patch minus its blur, in
 * 0..1 display units. Same patch and method as the Blender composite.
 */
export function measurePhotoGrain(photoRef: string | undefined): number {
  if (!photoRef) return 0.004;
  const known = grainSigmas.get(photoRef);
  if (known !== undefined) return known;
  const image = recallPhoto(photoRef);
  if (!image) return 0.004;
  const width = image.width;
  const height = image.height;
  const shortEdge = Math.min(width, height);
  const x0 = Math.round(width * 0.03);
  const y0 = Math.round(height * 0.04);
  const w = Math.max(8, Math.round(shortEdge * 0.18));
  const h = Math.max(8, Math.round(shortEdge * 0.12));
  // A margin keeps the blur free of edge effects.
  const margin = 8;
  const sharp = new OffscreenCanvas(w + margin * 2, h + margin * 2);
  const soft = new OffscreenCanvas(w + margin * 2, h + margin * 2);
  const sharpContext = sharp.getContext("2d", { willReadFrequently: true });
  const softContext = soft.getContext("2d", { willReadFrequently: true });
  let sigma = 0.004;
  if (sharpContext && softContext) {
    sharpContext.drawImage(image, x0 - margin, y0 - margin, sharp.width, sharp.height, 0, 0, sharp.width, sharp.height);
    softContext.filter = "blur(2px)";
    softContext.drawImage(sharp, 0, 0);
    const a = sharpContext.getImageData(margin, margin, w, h).data;
    const b = softContext.getImageData(margin, margin, w, h).data;
    let sum = 0;
    let sumSquares = 0;
    const count = a.length / 4;
    for (let index = 0; index < a.length; index += 4) {
      const d = (a[index] + a[index + 1] + a[index + 2] - b[index] - b[index + 1] - b[index + 2]) / 765;
      sum += d;
      sumSquares += d * d;
    }
    sigma = Math.sqrt(Math.max(0, sumSquares / count - (sum / count) ** 2));
  }
  grainSigmas.set(photoRef, sigma);
  if (grainSigmas.size > 8) {
    const oldest = grainSigmas.keys().next().value;
    if (oldest !== undefined) grainSigmas.delete(oldest);
  }
  return sigma;
}

/** Monochrome noise in photo pixels: one canvas adds, one canvas subtracts. */
function prepareNoise(width: number, height: number, sigma: number): boolean {
  const key = `${width}|${height}|${sigma.toFixed(5)}`;
  if (key === noiseKey && noisePlus && noiseMinus) return true;
  noisePlus = sized(noisePlus, width, height);
  noiseMinus = sized(noiseMinus, width, height);
  const plus = noisePlus.getContext("2d");
  const minus = noiseMinus.getContext("2d");
  if (!plus || !minus) return false;
  const plusImage = plus.createImageData(width, height);
  const minusImage = minus.createImageData(width, height);
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed + 0.5) / 4294967296;
  };
  for (let index = 0; index < plusImage.data.length; index += 4) {
    // Gaussian noise (Box-Muller), in 8 bit display units.
    const value = Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()) * sigma * 255;
    const target = value >= 0 ? plusImage.data : minusImage.data;
    const level = Math.min(255, Math.round(Math.abs(value)));
    target[index] = level;
    target[index + 1] = level;
    target[index + 2] = level;
    plusImage.data[index + 3] = 255;
    minusImage.data[index + 3] = 255;
  }
  plus.putImageData(plusImage, 0, 0);
  minus.putImageData(minusImage, 0, 0);
  noiseKey = key;
  return true;
}

function sized(canvas: OffscreenCanvas | null, width: number, height: number): OffscreenCanvas {
  if (!canvas) return new OffscreenCanvas(width, height);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  return canvas;
}

function blurInto(
  context: RingContext,
  source: RingSurface,
  radius: number,
  alpha: number,
): void {
  if (alpha <= 0) return;
  context.save();
  context.globalAlpha = Math.min(1, alpha);
  if (radius >= 0.25) context.filter = `blur(${radius.toFixed(2)}px)`;
  context.drawImage(source, 0, 0);
  context.restore();
}

/**
 * Draws the ring layer (contact shadow, then the ring) into `target`.
 * The target is resized to the layer rectangle times `pixelScale` and stays
 * transparent outside the ring. `supersample` is 1, 2 or 4: the ring is
 * rendered larger and reduced by exact halving steps. `region` (photo px, inside
 * the layer rectangle) draws only that part (the detail layer of a zoomed view).
 * Returns the rectangle in photo px, or null while the CAD or the photo is not ready.
 */
export function drawRingLayer(
  target: RingSurface,
  params: RingLayerParams,
  pixelScale: number,
  supersample: 1 | 2 | 4,
  frames = 1,
  region?: RingRect,
): RingRect | null {
  const rect = region ?? getRingLayerRect(params);
  const width = Math.max(1, Math.round(rect.width * pixelScale));
  const height = Math.max(1, Math.round(rect.height * pixelScale));
  let sample: number = supersample;
  const { look } = params;
  const derived = deriveLook(
    look.finish,
    look.light,
    look.material,
    look.match,
    { reachPct: look.shadowReachPct, strength: look.shadowStrength },
  );
  while (sample > 1 && Math.max(width, height) * sample > MAX_RENDER_EDGE) sample /= 2;

  // Several frames, each shifted by a part of a pixel, averaged: clean edges
  // (the frame accumulation of threepipe and of a path tracer).
  const count = Math.max(1, Math.min(32, Math.round(frames)));
  const request = {
    cacheId: params.cacheId,
    camera: params.camera,
    crop: rect,
    look: derived,
    neckOffsetMm: params.adjust.alongMm * params.pose.tipSign,
    outputHeight: height * sample,
    outputWidth: width * sample,
    pose: params.pose,
    screen: look.screen,
    shadowOpacity: look.shadowStrength * SHADOW_3D_SHARE,
    shadowSoftness: look.light.keySoftness,
    sizeFactor: params.adjust.sizeFactor,
  };
  let rendered: RingSurface | null = null;
  if (count === 1) {
    rendered = RingRenderer.get().render(request);
  } else {
    accum = sized(accum, width * sample, height * sample);
    const sum = accum.getContext("2d");
    if (sum) {
      sum.globalCompositeOperation = "source-over";
      sum.clearRect(0, 0, accum.width, accum.height);
      sum.globalCompositeOperation = "lighter";
      sum.globalAlpha = 1 / count;
      for (let index = 0; index < count; index += 1) {
        const frame = RingRenderer.get().render({ ...request, jitter: jitterOffset(index) });
        if (!frame) return null;
        sum.drawImage(frame, 0, 0);
      }
      sum.globalAlpha = 1;
      sum.globalCompositeOperation = "source-over";
      rendered = accum;
    }
  }
  if (!rendered) return null;
  if (sample === 4) {
    // First exact 2:1 reduction. The second one happens in the final draw.
    half = sized(half, width * 2, height * 2);
    const halfContext = half.getContext("2d");
    if (halfContext) {
      halfContext.clearRect(0, 0, half.width, half.height);
      halfContext.imageSmoothingEnabled = true;
      halfContext.imageSmoothingQuality = "high";
      halfContext.drawImage(rendered, 0, 0, half.width, half.height);
      rendered = half;
    }
  }

  if (target.width !== width) target.width = width;
  if (target.height !== height) target.height = height;
  const context = target.getContext("2d") as RingContext | null;
  if (!context) return null;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";

  const strength = params.look.shadowStrength;
  const reach = shadowReachPx(params) * pixelScale;
  if (strength > 0.001) {
    // Ring silhouette in black.
    silhouette = sized(silhouette, width, height);
    shadow = sized(shadow, width, height);
    const mask = silhouette.getContext("2d");
    const shade = shadow.getContext("2d");
    if (mask && shade) {
      mask.globalCompositeOperation = "source-over";
      mask.clearRect(0, 0, width, height);
      mask.imageSmoothingQuality = "high";
      mask.drawImage(rendered, 0, 0, width, height);
      mask.globalCompositeOperation = "source-in";
      mask.fillStyle = "#000";
      mask.fillRect(0, 0, width, height);

      // A soft spread plus a tight contact line.
      shade.globalCompositeOperation = "source-over";
      shade.clearRect(0, 0, width, height);
      blurInto(shade, silhouette, reach, strength * 0.3);
      blurInto(shade, silhouette, Math.max(0.6 * pixelScale, reach * 0.35), strength * 0.8);
      blurInto(shade, silhouette, Math.max(0.5 * pixelScale, reach * 0.1), strength);

      // The shadow falls on the finger only: keep it inside the marked finger,
      // with a soft edge so the marks do not need to be exact.
      const { dir, normal } = fingerImageFrame(params.marks);
      const [sx, sy] = params.pose.stationPx;
      const halfWidth = params.pose.fingerWidthPx * 0.56;
      const halfLength = params.pose.fingerWidthPx * 4;
      const corner = (along: number, across: number): [number, number] => [
        (sx + dir[0] * along + normal[0] * across - rect.x) * pixelScale,
        (sy + dir[1] * along + normal[1] * across - rect.y) * pixelScale,
      ];
      shade.save();
      shade.globalCompositeOperation = "destination-in";
      shade.filter = `blur(${(params.pose.fingerWidthPx * 0.07 * pixelScale).toFixed(2)}px)`;
      shade.beginPath();
      shade.moveTo(...corner(-halfLength, -halfWidth));
      shade.lineTo(...corner(halfLength, -halfWidth));
      shade.lineTo(...corner(halfLength, halfWidth));
      shade.lineTo(...corner(-halfLength, halfWidth));
      shade.closePath();
      shade.fillStyle = "#000";
      shade.fill();
      shade.restore();
      context.drawImage(shadow, 0, 0);
    }
  }

  // Photo match, in the order of the Blender composite: edge blur, gain,
  // black level, grain. All of it stays inside the ring pixels.
  const { comp } = derived;
  matched = sized(matched, width, height);
  const match = matched.getContext("2d");
  if (!match) {
    context.drawImage(rendered, 0, 0, width, height);
    return rect;
  }
  match.setTransform(1, 0, 0, 1, 0, 0);
  match.globalCompositeOperation = "source-over";
  match.filter = "none";
  match.clearRect(0, 0, width, height);
  match.imageSmoothingEnabled = true;
  match.imageSmoothingQuality = "high";
  // The edge softness blurs the ring outline only: the inside (the screen text,
  // the bezel lines) stays sharp. See ring-sharp.ts and pipeline/scripts/composite.py.
  const blur = matchEdgeBlurPx(comp.edgeBlurPx, pixelScale);
  // The Blender gain is linear. A display gain of gain^(1/2.2) is the same.
  const gain = Math.abs(comp.gain - 1) > 0.002 ? `brightness(${(comp.gain ** (1 / 2.2)).toFixed(4)})` : "";
  if (blur >= 0.1) {
    // Soft layer (blurred colour and alpha), then the sharp ring times the blurred
    // alpha over it: inside the ring the sharp pixels cover the soft ones fully.
    match.filter = [`blur(${blur.toFixed(2)}px)`, gain].filter(Boolean).join(" ");
    match.drawImage(rendered, 0, 0, width, height);
    crisp = sized(crisp, width, height);
    const sharp = crisp.getContext("2d");
    if (sharp) {
      sharp.setTransform(1, 0, 0, 1, 0, 0);
      sharp.globalCompositeOperation = "source-over";
      sharp.clearRect(0, 0, width, height);
      sharp.imageSmoothingEnabled = true;
      sharp.imageSmoothingQuality = "high";
      sharp.filter = gain || "none";
      sharp.drawImage(rendered, 0, 0, width, height);
      sharp.globalCompositeOperation = "destination-in";
      sharp.filter = `blur(${blur.toFixed(2)}px)`;
      sharp.drawImage(rendered, 0, 0, width, height);
      sharp.filter = "none";
      sharp.globalCompositeOperation = "source-over";
      match.filter = "none";
      match.drawImage(crisp, 0, 0);
    }
  } else {
    match.filter = gain || "none";
    match.drawImage(rendered, 0, 0, width, height);
  }
  match.filter = "none";
  const sigma = measurePhotoGrain(params.photoRef) * comp.grain;
  const lift = comp.blackLevel[0] > 0.0005;
  const noisy = sigma > 0.0005 && prepareNoise(rect.width, rect.height, sigma);
  if (!lift && !noisy) {
    context.drawImage(matched, 0, 0);
    return rect;
  }
  // Canvas blending mixes the fill colour into soft edge pixels. Stack the
  // ring on itself first: the colour stays, the edge becomes almost opaque.
  for (let pass = 0; pass < 3; pass += 1) match.drawImage(matched, 0, 0);
  const to8 = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 255);
  if (lift) {
    // Screen with the black colour: out = black + in * (1 - black).
    match.globalCompositeOperation = "screen";
    match.fillStyle = `rgb(${to8(comp.blackLevel[0])} ${to8(comp.blackLevel[1])} ${to8(comp.blackLevel[2])})`;
    match.fillRect(0, 0, width, height);
  }
  if (noisy && noisePlus && noiseMinus) {
    match.globalCompositeOperation = "lighter";
    match.drawImage(noisePlus, 0, 0, width, height);
    match.globalCompositeOperation = "difference";
    match.drawImage(noiseMinus, 0, 0, width, height);
  }
  // The passes above also painted outside the ring. Keep the ring pixels only.
  match.globalCompositeOperation = "destination-in";
  if (blur >= 0.1) match.filter = `blur(${blur.toFixed(2)}px)`;
  match.drawImage(rendered, 0, 0, width, height);
  match.filter = "none";
  match.globalCompositeOperation = "source-over";

  context.drawImage(matched, 0, 0);
  return rect;
}
