/**
 * Sharp ring in the live view (docs/screen_sharp/results.txt).
 *
 * 1. Edge softness. The photo match blur is set in photo pixels. It softens the
 *    ring outline only (the inside, with the screen text, stays sharp), and in
 *    output pixels it stops growing above 2 output pixels for each photo pixel.
 *    Native export (scale 1), PNG 2x and the view at 100 % on a 2x display keep
 *    the old outline; a zoomed view does not blur the outline over many pixels.
 * 2. Backing. The base layer covers the whole ring rectangle, with a cap on its
 *    edge. When the cap is lower than the device pixels on screen (zoom on a big
 *    photo), a detail layer covers only the visible part of the ring at the full
 *    device pixel size.
 */

export type PhotoRect = Readonly<{ x: number; y: number; width: number; height: number }>;

/** Output pixels for each photo pixel above which the outline blur stops growing. */
export const EDGE_BLUR_SCALE_CAP = 2;
/** Largest edge of the base layer, device px. */
export const BASE_LAYER_MAX_EDGE = 3072;
/** Largest edge of the detail layer, device px. */
export const DETAIL_LAYER_MAX_EDGE = 4096;
/** Extra region around the visible part, as a part of the visible size on each side. */
export const DETAIL_MARGIN = 0.25;
/** The detail layer is used only when the base layer has less than this part of the needed pixels. */
export const DETAIL_NEED_RATIO = 0.98;

/** Outline blur radius in output px for an edge softness in photo px. */
export function matchEdgeBlurPx(edgeBlurPhotoPx: number, pixelScale: number): number {
  if (!(edgeBlurPhotoPx > 0) || !(pixelScale > 0)) return 0;
  return edgeBlurPhotoPx * Math.min(pixelScale, EDGE_BLUR_SCALE_CAP);
}

/** Device px for each photo px of the base layer: the wanted value, with the edge cap. */
export function baseLayerScale(rect: PhotoRect, wanted: number, maxEdge = BASE_LAYER_MAX_EDGE): number {
  const edge = Math.max(1, rect.width, rect.height);
  return Math.max(1e-3, Math.min(Math.max(1, wanted), maxEdge / edge));
}

export function intersect(a: PhotoRect, b: PhotoRect): PhotoRect | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? { height: y1 - y0, width: x1 - x0, x: x0, y: y0 } : null;
}

function grow(rect: PhotoRect, part: number): PhotoRect {
  const dx = rect.width * part;
  const dy = rect.height * part;
  return { height: rect.height + dy * 2, width: rect.width + dx * 2, x: rect.x - dx, y: rect.y - dy };
}

/** Whole photo px that contain `rect`. */
function snap(rect: PhotoRect): PhotoRect {
  const x0 = Math.floor(rect.x);
  const y0 = Math.floor(rect.y);
  return { height: Math.ceil(rect.y + rect.height) - y0, width: Math.ceil(rect.x + rect.width) - x0, x: x0, y: y0 };
}

export type DetailPlan = Readonly<{ region: PhotoRect; pixelScale: number }>;

/**
 * Detail layer for one ring, or null when the base layer is sharp enough or the
 * ring is not on screen. `visible` is the photo region in the viewport (photo
 * px), `wanted` the device px for each photo px, `baseScale` the base layer scale.
 */
export function detailLayerPlan(
  rect: PhotoRect,
  visible: PhotoRect,
  wanted: number,
  baseScale: number,
  maxEdge = DETAIL_LAYER_MAX_EDGE,
): DetailPlan | null {
  if (!(wanted > 0) || baseScale >= wanted * DETAIL_NEED_RATIO) return null;
  const seen = intersect(rect, visible);
  if (!seen) return null;
  // The margin first gets smaller, then the scale, so the layer stays in the edge limit.
  for (const part of [DETAIL_MARGIN, DETAIL_MARGIN / 2, 0]) {
    const region = snap(intersect(rect, grow(visible, part)) ?? seen);
    if (Math.max(region.width, region.height) * wanted <= maxEdge) return { pixelScale: wanted, region };
  }
  const region = snap(seen);
  const pixelScale = maxEdge / Math.max(1, region.width, region.height);
  return pixelScale > baseScale * 1.02 ? { pixelScale, region } : null;
}

/** True when `outer` holds `inner` (photo px). */
export function rectContains(outer: PhotoRect, inner: PhotoRect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * CSS clip-path for the base layer that leaves out the region of the detail
 * layer (no double shadow or double soft edge under it), or "none".
 */
export function baseHoleClipPath(base: PhotoRect, hole: PhotoRect | null): string {
  const cut = hole ? intersect(base, hole) : null;
  if (!cut || base.width <= 0 || base.height <= 0) return "none";
  const px = (x: number) => `${(((x - base.x) / base.width) * 100).toFixed(4)}%`;
  const py = (y: number) => `${(((y - base.y) / base.height) * 100).toFixed(4)}%`;
  const [l, t, r, b] = [px(cut.x), py(cut.y), px(cut.x + cut.width), py(cut.y + cut.height)];
  return `polygon(evenodd, 0% 0%, 100% 0%, 100% 100%, 0% 100%, 0% 0%, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})`;
}
