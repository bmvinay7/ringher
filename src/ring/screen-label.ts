/**
 * Screen label geometry, shared by the live glass shader, the Blender screen
 * pass and the on-canvas label handles.
 *
 * Frame: the screen canvas in ring-local millimetres, the bounds of the screen
 * top glass of the ring model (RING_FRAME.screenBoundsMm, also in
 * public/ring/ui/manifest.json canvas_mm): image right = +X, image top = +Y
 * (away from the side marker). The label is the screen image placed
 * on this canvas, then moved, scaled and turned.
 */
import type { Vec2 } from "./pose";
import { RING_FRAME } from "./ring-model";

const [SCREEN_LOW, SCREEN_HIGH] = RING_FRAME.screenBoundsMm;
export const SCREEN_CANVAS_MM = {
  x: [SCREEN_LOW[0], SCREEN_HIGH[0]],
  y: [SCREEN_LOW[1], SCREEN_HIGH[1]],
} as const;

export type ScreenFit = "fill" | "fit";

export type ScreenLabelTransform = Readonly<{
  /** Move of the label centre, as a fraction of the canvas width (+ = +X) and height (+ = +Y). */
  offsetX: number;
  offsetY: number;
  /** 1 = the size from the fit mode. */
  scale: number;
  /** Degrees, counterclockwise in the image's own view (x right, y up). */
  rotationDeg: number;
  fit: ScreenFit;
}>;

export const DEFAULT_SCREEN_LABEL: ScreenLabelTransform = {
  fit: "fill",
  offsetX: 0,
  offsetY: 0,
  rotationDeg: 0,
  scale: 1,
};

const canvasW = SCREEN_CANVAS_MM.x[1] - SCREEN_CANVAS_MM.x[0];
const canvasH = SCREEN_CANVAS_MM.y[1] - SCREEN_CANVAS_MM.y[0];
const canvasCx = (SCREEN_CANVAS_MM.x[0] + SCREEN_CANVAS_MM.x[1]) / 2;
const canvasCy = (SCREEN_CANVAS_MM.y[0] + SCREEN_CANVAS_MM.y[1]) / 2;

/**
 * Label half size in mm before rotation. "fill" covers the canvas (the image
 * keeps its aspect and may be cut by the glass), "fit" fits inside the canvas.
 * `imageAspect` = image width / image height. A built-in screen made for the
 * canvas has the canvas aspect, so both modes give the canvas rectangle.
 */
export function labelHalfSizeMm(t: ScreenLabelTransform, imageAspect: number): Vec2 {
  const canvasAspect = canvasW / canvasH;
  const aspect = imageAspect > 0 && Number.isFinite(imageAspect) ? imageAspect : canvasAspect;
  const wider = aspect > canvasAspect;
  const useWidth = t.fit === "fill" ? !wider : wider;
  const w = useWidth ? canvasW : canvasH * aspect;
  const h = useWidth ? canvasW / aspect : canvasH;
  return [(w / 2) * t.scale, (h / 2) * t.scale];
}

export function labelCentreMm(t: ScreenLabelTransform): Vec2 {
  return [canvasCx + t.offsetX * canvasW, canvasCy + t.offsetY * canvasH];
}

/** Label corners in ring-local mm (x, y; z is the glass top): top left, top right, bottom right, bottom left. */
export function labelCornersMm(t: ScreenLabelTransform, imageAspect: number): [Vec2, Vec2, Vec2, Vec2] {
  const [hw, hh] = labelHalfSizeMm(t, imageAspect);
  const [cx, cy] = labelCentreMm(t);
  const a = (t.rotationDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const at = (u: number, v: number): Vec2 => [cx + u * c - v * s, cy + u * s + v * c];
  return [at(-hw, hh), at(hw, hh), at(hw, -hh), at(-hw, -hh)];
}

/**
 * Image coordinates (0..1, origin top left, as a texture lookup with y down)
 * for a ring-local point on the glass, or null outside the label.
 */
export function labelUvAt(p: Vec2, t: ScreenLabelTransform, imageAspect: number): Vec2 | null {
  const [hw, hh] = labelHalfSizeMm(t, imageAspect);
  const [cx, cy] = labelCentreMm(t);
  const a = (-t.rotationDeg * Math.PI) / 180;
  const dx = p[0] - cx;
  const dy = p[1] - cy;
  const u = dx * Math.cos(a) - dy * Math.sin(a);
  const v = dx * Math.sin(a) + dy * Math.cos(a);
  if (Math.abs(u) > hw || Math.abs(v) > hh) return null;
  return [(u + hw) / (2 * hw), (hh - v) / (2 * hh)];
}
