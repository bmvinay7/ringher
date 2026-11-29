/**
 * Hand detection for automatic finger marks. MediaPipe Hand Landmarker runs
 * fully offline: the wasm runtime and the float16 model are bundled in
 * public/ring/hand/ and load on the first call only.
 *
 * Usage from the editor:
 *   const hands = await detectHands(bitmap, photo.width, photo.height);
 *   const hand = hands.find((h) => h.indexVisible);
 *   if (hand) store hand.marks as the StoredMarks of the photo.
 */

import type { HandLandmarker, HandLandmarkerResult } from "@mediapipe/tasks-vision";

import { refineFingerMarks, regionSampler, SEARCH_REACH, type FingerEdgeReason } from "./finger-edges";
import { landmarkBox, marksFromLandmarks, type IndexState } from "./hand-marks";
import type { Vec2, Vec3 } from "./pose";
import { defaultEdgeDistance, type StoredMarks } from "./ring-state";

export type HandBox = Readonly<{ x: number; y: number; w: number; h: number }>;

export type DetectedHand = Readonly<{
  marks: StoredMarks;
  /** The subject's hand as MediaPipe labels it. */
  handedness: "Left" | "Right";
  /** Handedness score from MediaPipe (the task gives no separate detection score). */
  score: number;
  /** Hand bounds in photo pixels. */
  box: HandBox;
  /** False when the index finger is curled or points at the camera. The app can skip that hand. */
  indexVisible: boolean;
  /** Why indexVisible is false ("ok" when it is true). */
  indexState: IndexState;
  /** 0..1, how sure the thumb side (toggle side) is. Below about 0.4 the knuckle line was end-on. */
  thumbSideConfidence: number;
  /** All 21 landmarks in photo pixels. */
  landmarks: readonly Vec2[];
  /** The marks from the landmarks alone, before the edge refinement. */
  landmarkMarks: StoredMarks;
  /** The edge refinement from the photo pixels (finger-edges.ts). `refined` false keeps the landmark marks. */
  edgeFit: Readonly<{
    refined: boolean;
    reason: FingerEdgeReason | "off";
    confidence: number;
    widthRatio: number | null;
    centreShiftPx: number | null;
    /** Edge points of the scan lines, photo px (for overlays). */
    edgePoints: readonly Readonly<{ point: Vec2; used: boolean }>[];
  }>;
}>;

export type DetectSource = ImageBitmap | HTMLImageElement | HTMLCanvasElement;

export type DetectOptions = Readonly<{
  /** "auto" runs tiles on wide or tall photos and when the full pass finds nothing. */
  tiles?: "auto" | "always" | "never";
  /** "default" keeps the app default width; "measured" uses the world landmark width. */
  edges?: "default" | "measured";
  /** Moves the marks onto the finger centre line and sets the width from the photo pixels (default true). */
  refine?: boolean;
}>;

/** Long side of the image that the model sees, px. */
export const DETECT_LONG_SIDE = 1280;
const HAND_ASSET_DIR = `${import.meta.env.BASE_URL}ring/hand`;
const MODEL_FILE = "hand_landmarker.task";
/** A tile detection with a landmark this close to an inner tile edge (part of the tile) is cut off. */
const TILE_EDGE_MARGIN = 0.02;
/** Two detections whose boxes share this part of the smaller box are the same hand. */
const SAME_HAND_OVERLAP = 0.5;

let landmarkerPromise: Promise<HandLandmarker> | null = null;

function assetBase(): string {
  return new URL(HAND_ASSET_DIR, window.location.href).href.replace(/\/$/u, "");
}

/** Loads the model on first use. Later calls share the same instance. */
export function loadHandLandmarker(): Promise<HandLandmarker> {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const { FilesetResolver, HandLandmarker } = await import("@mediapipe/tasks-vision");
      const base = assetBase();
      const fileset = await FilesetResolver.forVisionTasks(base);
      return HandLandmarker.createFromOptions(fileset, {
        baseOptions: { delegate: "CPU", modelAssetPath: `${base}/${MODEL_FILE}` },
        minHandDetectionConfidence: 0.35,
        minHandPresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
        numHands: 6,
        runningMode: "IMAGE",
      });
    })();
    landmarkerPromise.catch(() => {
      landmarkerPromise = null;
    });
  }
  return landmarkerPromise;
}

/** Frees the model. The next detectHands call loads it again. */
export async function closeHandLandmarker(): Promise<void> {
  const pending = landmarkerPromise;
  landmarkerPromise = null;
  if (pending) (await pending.catch(() => null))?.close();
}

function sourceSize(source: DetectSource): { w: number; h: number } {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    return { h: source.naturalHeight || source.height, w: source.naturalWidth || source.width };
  }
  return { h: source.height, w: source.width };
}

type Rect = { x: number; y: number; w: number; h: number };

type Candidate = {
  points: Vec2[];
  world: Vec3[] | null;
  handedness: "Left" | "Right";
  score: number;
  /** Lower is preferred: 0 full pass, 1 tile, 2 tile but cut by the tile edge. */
  rank: number;
  bounds: Rect;
};

let scratch: HTMLCanvasElement | null = null;
let edgeScratch: HTMLCanvasElement | null = null;
/** Long side of the region that the edge refinement reads, px. */
const EDGE_REGION_LONG_SIDE = 512;

/** Draws a photo rectangle (photo px) into a canvas with the long side at most DETECT_LONG_SIDE. */
function drawRegion(source: DetectSource, photoW: number, photoH: number, rect: Rect): HTMLCanvasElement {
  const src = sourceSize(source);
  const sx = src.w / photoW;
  const sy = src.h / photoH;
  const scale = Math.min(1, DETECT_LONG_SIDE / Math.max(rect.w * sx, rect.h * sy));
  const canvas = scratch ?? (scratch = document.createElement("canvas"));
  canvas.width = Math.max(1, Math.round(rect.w * sx * scale));
  canvas.height = Math.max(1, Math.round(rect.h * sy * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is not available for hand detection.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, rect.x * sx, rect.y * sy, rect.w * sx, rect.h * sy, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function boundsOf(points: readonly Vec2[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { h: y1 - y0, w: x1 - x0, x: x0, y: y0 };
}

function overlapOfSmaller(a: Rect, b: Rect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const smaller = Math.max(1e-6, Math.min(a.w * a.h, b.w * b.h));
  return (ix * iy) / smaller;
}

function runPass(
  landmarker: HandLandmarker,
  source: DetectSource,
  photoW: number,
  photoH: number,
  rect: Rect,
  rank: number,
): Candidate[] {
  const canvas = drawRegion(source, photoW, photoH, rect);
  const result: HandLandmarkerResult = landmarker.detect(canvas);
  const isTile = rank > 0;
  const out: Candidate[] = [];
  result.landmarks.forEach((hand, i) => {
    if (hand.length < 21) return;
    const points: Vec2[] = hand.map((p) => [rect.x + p.x * rect.w, rect.y + p.y * rect.h]);
    const worldRaw = result.worldLandmarks[i];
    const world: Vec3[] | null =
      worldRaw && worldRaw.length >= 21 ? worldRaw.map((p) => [p.x, p.y, p.z]) : null;
    const category = result.handedness[i]?.[0];
    const handedness: "Left" | "Right" = category?.categoryName === "Left" ? "Left" : "Right";
    let cut = false;
    if (isTile) {
      const mx = TILE_EDGE_MARGIN;
      const innerLeft = rect.x > 0;
      const innerTop = rect.y > 0;
      const innerRight = rect.x + rect.w < photoW - 0.5;
      const innerBottom = rect.y + rect.h < photoH - 0.5;
      cut = hand.some(
        (p) =>
          (innerLeft && p.x < mx) ||
          (innerRight && p.x > 1 - mx) ||
          (innerTop && p.y < mx) ||
          (innerBottom && p.y > 1 - mx),
      );
    }
    out.push({
      bounds: boundsOf(points),
      handedness,
      points,
      rank: isTile ? (cut ? 2 : 1) : 0,
      score: category?.score ?? 0,
      world,
    });
  });
  return out;
}

/**
 * The edge refinement for one hand: reads the pixels around the proximal
 * segment (a small copy, at most EDGE_REGION_LONG_SIDE px) and refines the marks.
 */
function refineFromPixels(
  source: DetectSource,
  photoW: number,
  photoH: number,
  marks: StoredMarks,
): ReturnType<typeof refineFingerMarks> | null {
  const { base, joint } = marks;
  if (!base || !joint) return null;
  const reach = SEARCH_REACH * defaultEdgeDistance(base, joint) + 4;
  const x0 = Math.max(0, Math.floor(Math.min(base[0], joint[0]) - reach));
  const y0 = Math.max(0, Math.floor(Math.min(base[1], joint[1]) - reach));
  const x1 = Math.min(photoW, Math.ceil(Math.max(base[0], joint[0]) + reach));
  const y1 = Math.min(photoH, Math.ceil(Math.max(base[1], joint[1]) + reach));
  if (x1 - x0 < 4 || y1 - y0 < 4) return null;
  const src = sourceSize(source);
  const sx = src.w / photoW;
  const sy = src.h / photoH;
  const scale = Math.min(sx, sy, EDGE_REGION_LONG_SIDE / Math.max(x1 - x0, y1 - y0));
  const canvas = edgeScratch ?? (edgeScratch = document.createElement("canvas"));
  canvas.width = Math.max(1, Math.round((x1 - x0) * scale));
  canvas.height = Math.max(1, Math.round((y1 - y0) * scale));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy, 0, 0, canvas.width, canvas.height);
  let pixels: ImageData;
  try {
    pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null; // Unreadable pixels: keep the landmark marks.
  }
  const sample = regionSampler(pixels, x0, y0, canvas.width / (x1 - x0));
  return refineFingerMarks(marks, sample, { height: photoH, width: photoW });
}

/** Strips along the long side, each 1.5 times the even share, so hands on a seam sit whole in one strip. */
export function tileRects(width: number, height: number): Rect[] {
  const wide = width >= height;
  const long = wide ? width : height;
  const short = wide ? height : width;
  const aspect = long / short;
  const count = aspect >= 1.6 ? 3 : 2;
  const span = Math.min(long, (long / count) * 1.5);
  const rects: Rect[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = ((long - span) * i) / (count - 1);
    rects.push(wide ? { h: height, w: span, x: start, y: 0 } : { h: span, w: width, x: 0, y: start });
  }
  return rects;
}

/**
 * Finds every hand in the photo and returns the index finger marks for each,
 * sorted left to right. Points are photo pixels (`width` x `height`), also
 * when the source is a smaller copy of the photo.
 */
export async function detectHands(
  image: DetectSource,
  width: number,
  height: number,
  options: DetectOptions = {},
): Promise<DetectedHand[]> {
  const landmarker = await loadHandLandmarker();
  const full: Rect = { h: height, w: width, x: 0, y: 0 };
  const candidates = runPass(landmarker, image, width, height, full, 0);

  const tiles = options.tiles ?? "auto";
  const aspect = Math.max(width, height) / Math.min(width, height);
  if (tiles === "always" || (tiles === "auto" && (aspect >= 1.3 || candidates.length === 0))) {
    for (const rect of tileRects(width, height)) {
      candidates.push(...runPass(landmarker, image, width, height, rect, 1));
    }
  }

  // Keep one detection per hand: full pass first, then whole tile hands, then cut ones.
  candidates.sort((a, b) => a.rank - b.rank || b.score - a.score);
  const kept: Candidate[] = [];
  for (const c of candidates) {
    if (kept.some((k) => overlapOfSmaller(k.bounds, c.bounds) > SAME_HAND_OVERLAP)) continue;
    kept.push(c);
  }

  return kept
    .map((c): DetectedHand => {
      const result = marksFromLandmarks(c.points, { edges: options.edges, height, width, world: c.world });
      // The refinement only runs on the default width: a "measured" width stays as asked.
      const fit =
        options.refine !== false && options.edges !== "measured" && result.indexVisible
          ? refineFromPixels(image, width, height, result.marks)
          : null;
      return {
        box: landmarkBox(c.points, width, height),
        handedness: c.handedness,
        indexState: result.indexState,
        indexVisible: result.indexVisible,
        landmarks: c.points,
        edgeFit: fit
          ? {
              centreShiftPx: fit.centreShiftPx,
              confidence: fit.confidence,
              edgePoints: fit.edgePoints,
              reason: fit.reason,
              refined: fit.refined,
              widthRatio: fit.widthRatio,
            }
          : { centreShiftPx: null, confidence: 0, edgePoints: [], reason: "off", refined: false, widthRatio: null },
        landmarkMarks: result.marks,
        marks: fit?.refined ? fit.marks : result.marks,
        score: Math.round(c.score * 1000) / 1000,
        thumbSideConfidence: result.thumbSideConfidence,
      };
    })
    .sort((a, b) => a.box.x + a.box.w / 2 - (b.box.x + b.box.w / 2));
}
