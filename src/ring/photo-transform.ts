/**
 * The photo buttons 90, Flip H and Flip V. The runtime only turns the photo
 * on screen; the marks, the live ring and the final render use the photo
 * pixels. So the turn or flip is baked into a new photo file, and the finger
 * marks move with it.
 *
 * Order of the runtime (CSS `rotate(r) scale(sx, sy)`): first the flips, then
 * the turn, clockwise on screen (image y points down).
 */
import type { Vec2 } from "./pose";
import type { StoredMarks } from "./ring-state";

export type PhotoTransform = Readonly<{
  rotationDeg?: number;
  flipHorizontal?: boolean;
  flipVertical?: boolean;
}>;

export function quarterTurns(transform: PhotoTransform | undefined): 0 | 1 | 2 | 3 {
  const turns = ((Math.round((transform?.rotationDeg ?? 0) / 90) % 4) + 4) % 4;
  return turns as 0 | 1 | 2 | 3;
}

export function isIdentity(transform: PhotoTransform | undefined): boolean {
  return !transform || (quarterTurns(transform) === 0 && !transform.flipHorizontal && !transform.flipVertical);
}

/** Size of the photo after the transform. */
export function transformedSize(width: number, height: number, transform: PhotoTransform): [number, number] {
  return quarterTurns(transform) % 2 === 1 ? [height, width] : [width, height];
}

/** Maps a point of the old photo (pixels) to the new photo. */
export function mapPoint(p: Vec2, width: number, height: number, transform: PhotoTransform): Vec2 {
  let x = transform.flipHorizontal ? width - p[0] : p[0];
  let y = transform.flipVertical ? height - p[1] : p[1];
  let w = width;
  let h = height;
  for (let turn = 0; turn < quarterTurns(transform); turn += 1) {
    // One clockwise quarter turn: (x, y) -> (h - y, x), size (w, h) -> (h, w).
    [x, y] = [h - y, x];
    [w, h] = [h, w];
  }
  return [x, y];
}

/**
 * Moves the marks. A turn keeps the two edge distances. One flip mirrors the
 * photo, so the finger normal points the other way and the edges swap.
 */
export function mapMarks(marks: StoredMarks, width: number, height: number, transform: PhotoTransform): StoredMarks {
  const map = (p: Vec2 | null) => (p ? mapPoint(p, width, height, transform) : null);
  const mirrored = Boolean(transform.flipHorizontal) !== Boolean(transform.flipVertical);
  return {
    base: map(marks.base),
    edgeA: mirrored ? marks.edgeB : marks.edgeA,
    edgeB: mirrored ? marks.edgeA : marks.edgeB,
    joint: map(marks.joint),
    thumb: map(marks.thumb),
  };
}

/** Draws the photo with the transform into a new canvas. */
export function bakePhoto(image: CanvasImageSource, width: number, height: number, transform: PhotoTransform): OffscreenCanvas {
  const [outW, outH] = transformedSize(width, height, transform);
  const canvas = new OffscreenCanvas(outW, outH);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("The photo could not be turned: no 2D canvas.");
  context.translate(outW / 2, outH / 2);
  context.rotate((quarterTurns(transform) * Math.PI) / 2);
  context.scale(transform.flipHorizontal ? -1 : 1, transform.flipVertical ? -1 : 1);
  context.drawImage(image, -width / 2, -height / 2, width, height);
  return canvas;
}

/** "hand.jpg" -> "hand-v2.jpg", "hand-v2.jpg" -> "hand-v3.jpg". */
export function nextPhotoName(name: string, extension: string): string {
  const stem = name.replace(/\.[^.]+$/u, "");
  const match = /^(.*)-v(\d+)$/u.exec(stem);
  const base = match ? match[1] : stem;
  const version = match ? Number(match[2]) + 1 : 2;
  return `${base}-v${version}.${extension}`;
}
