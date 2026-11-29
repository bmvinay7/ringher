/**
 * Hand landmarks to finger marks. Pure geometry, no MediaPipe import, so the
 * tests can feed synthetic hands.
 *
 * Landmark order is the MediaPipe hand model (21 points):
 * 0 wrist, 1-4 thumb (CMC, MCP, IP, tip), 5-8 index (MCP, PIP, DIP, tip),
 * 9-12 middle, 13-16 ring, 17-20 pinky.
 *
 * Mapping to the app marks (see pose.ts and marks-check.ts):
 * - base  = index MCP (landmark 5), the base knuckle (station 0).
 * - joint = index PIP (landmark 6), the first joint (station 1).
 * - thumb = a point beside the proximal segment on the thumb side. The pose
 *   solver only reads the side of this point, so it is placed at a fixed
 *   distance from the axis, not on a thumb landmark (a thumb tip can cross
 *   the index axis in a pinch or a chin pose).
 * - edgeA / edgeB = null by default, so the app uses defaultEdgeDistance.
 *   `edges: "measured"` sets a width from the world landmarks instead.
 */

import { fingerImageFrame, type Vec2, type Vec3 } from "./pose";
import { defaultEdgeDistance, type StoredMarks } from "./ring-state";

export const HAND_LANDMARK_COUNT = 21;

export const LM = {
  wrist: 0,
  thumbCmc: 1,
  thumbMcp: 2,
  thumbIp: 3,
  thumbTip: 4,
  indexMcp: 5,
  indexPip: 6,
  indexDip: 7,
  indexTip: 8,
  middleMcp: 9,
  ringMcp: 13,
  pinkyMcp: 17,
} as const;

/** Bones of the hand model, used to fit the image scale of the world landmarks. */
const BONES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

/** Thumb mark distance from the axis, in edge distances (the check needs at least 0.8). */
export const THUMB_MARK_EDGE_DISTANCES = 2.75;
/** Half finger width per unforeshortened proximal segment length (same ratio as defaultEdgeDistance). */
export const EDGE_PER_SEGMENT = 0.24;
/**
 * Bend at PIP plus DIP (degrees, 3D) above which the finger counts as curled,
 * when the tip also folds back toward the wrist. Real photos: folded fingers
 * read 87 to 176, visible index fingers 41 to 119 (and their tips never fold back).
 */
export const CURL_BEND_DEG = 80;
/** The same bend measured in the image (no world landmarks). Higher, because 2D angles grow with foreshortening. */
export const CURL_BEND_DEG_2D = 120;
/** Image length of the proximal segment / its 3D length below this: the segment points at the camera. */
export const MIN_SEGMENT_VISIBLE_RATIO = 0.35;
/** Image length of the proximal segment / palm size below this: too short to place a ring (2D fallback). */
export const MIN_SEGMENT_PALM_RATIO = 0.15;

export type IndexState = "ok" | "curled" | "end-on";

export type HandMarksOptions = Readonly<{
  /** World landmarks (metres, camera-aligned axes) from the same detection. */
  world?: readonly Vec3[] | null;
  /** Photo size, px. The thumb mark is kept inside it. */
  width?: number;
  height?: number;
  /**
   * "default": edges stay null (the app default width). "measured": width from
   * the world landmarks. On real photos "measured" was 0.70 to 0.94 of the manual
   * width and the default 0.92 to 1.57, so the default is the better choice.
   */
  edges?: "default" | "measured";
}>;

export type HandMarksResult = Readonly<{
  marks: StoredMarks;
  indexVisible: boolean;
  indexState: IndexState;
  /** +1 when the thumb is on the +normal side of base to joint, -1 on the -normal side. */
  thumbSide: 1 | -1;
  /** 0..1 from the knuckle line. At most 0.4 when the knuckle line is end-on and the thumb decides. */
  thumbSideConfidence: number;
  /** Half width that a "measured" mode gives, px (null without world landmarks). */
  measuredEdge: number | null;
  /** The default half width, px. */
  defaultEdge: number;
  /** 3D bend at PIP plus DIP, degrees (2D when there are no world landmarks). */
  curlDeg: number;
}>;

const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
const len2 = (a: Vec2): number => Math.hypot(a[0], a[1]);
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len3 = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const round1 = (v: number): number => Math.round(v * 10) / 10;

function angleDeg(a: readonly number[], b: readonly number[]): number {
  let d = 0;
  let la = 0;
  let lb = 0;
  for (let i = 0; i < a.length; i += 1) {
    d += a[i] * b[i];
    la += a[i] * a[i];
    lb += b[i] * b[i];
  }
  const l = Math.sqrt(la * lb);
  if (l === 0) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, d / l))) * 180) / Math.PI;
}

/**
 * Image px per world metre: least squares fit of the bone lengths in the image
 * against the same bones in world x/y (camera-aligned, so x/y is the projection).
 */
export function imageScaleFromWorld(points: readonly Vec2[], world: readonly Vec3[]): number | null {
  let num = 0;
  let den = 0;
  for (const [i, j] of BONES) {
    const img = len2(sub2(points[j], points[i]));
    const w = Math.hypot(world[j][0] - world[i][0], world[j][1] - world[i][1]);
    num += img * w;
    den += w * w;
  }
  return den > 0 && num > 0 ? num / den : null;
}

/**
 * Which side of the index axis (base to joint) the thumb is on: the radial
 * side of the index finger, where the toggle must face.
 * Main cue: the knuckle line. Pinky MCP (17) to index MCP (5) and middle MCP
 * (9) to index MCP (5) both point to the thumb side. The thumb landmarks are
 * only a fallback when the knuckle line is degenerate (seen end-on): on real
 * photos with a bent, crossed or hidden thumb they point the wrong way.
 */
export function thumbSideOf(points: readonly Vec2[]): { side: 1 | -1; confidence: number } {
  const { normal } = fingerImageFrame({ base: points[LM.indexMcp], joint: points[LM.indexPip] });
  const across = (from: number): { value: number; length: number } => {
    const v = sub2(points[LM.indexMcp], points[from]);
    const length = len2(v);
    return { length, value: length > 0 ? dot2(v, normal) / length : 0 };
  };
  const pinky = across(LM.pinkyMcp);
  const middle = across(LM.middleMcp);
  const k = (pinky.value + middle.value) / 2; // -1..1
  const palm = len2(sub2(points[LM.middleMcp], points[LM.wrist])) || 1;
  const degenerate = pinky.length < 0.15 * palm || Math.abs(k) < 0.2;
  if (!degenerate) {
    return { confidence: Math.round(Math.min(1, Math.abs(k)) * 100) / 100, side: k >= 0 ? 1 : -1 };
  }
  // Knuckle line seen end-on: use the thumb MCP and IP beside the index MCP.
  const thumbBase: Vec2 = [
    (points[LM.thumbMcp][0] + points[LM.thumbIp][0]) / 2,
    (points[LM.thumbMcp][1] + points[LM.thumbIp][1]) / 2,
  ];
  const toThumb = sub2(thumbBase, points[LM.indexMcp]);
  const t = dot2(toThumb, normal) / (len2(toThumb) || 1);
  const score = Math.abs(t) > Math.abs(k) ? t : k;
  return { confidence: Math.round(Math.min(0.4, Math.abs(score) * 0.4) * 100) / 100, side: score >= 0 ? 1 : -1 };
}

/** Curl and end-on checks for the index finger. */
export function indexStateOf(
  points: readonly Vec2[],
  world: readonly Vec3[] | null | undefined,
): { state: IndexState; curlDeg: number } {
  const p = points;
  const segImg = len2(sub2(p[LM.indexPip], p[LM.indexMcp]));
  if (world && world.length >= HAND_LANDMARK_COUNT) {
    const w = world;
    const bone1 = sub3(w[6], w[5]);
    const bone2 = sub3(w[7], w[6]);
    const bone3 = sub3(w[8], w[7]);
    const curlDeg = angleDeg(bone1, bone2) + angleDeg(bone2, bone3);
    const tipFolded = len3(sub3(w[8], w[0])) < len3(sub3(w[6], w[0]));
    if (curlDeg > CURL_BEND_DEG && tipFolded) return { curlDeg, state: "curled" };
    const seg3 = len3(bone1);
    const segXY = Math.hypot(bone1[0], bone1[1]);
    if (seg3 > 0 && segXY / seg3 < MIN_SEGMENT_VISIBLE_RATIO) return { curlDeg, state: "end-on" };
    return { curlDeg, state: "ok" };
  }
  // 2D fallback (no world landmarks). Weaker: a finger toward the camera can read as curled.
  const curlDeg =
    angleDeg(sub2(p[6], p[5]), sub2(p[7], p[6])) + angleDeg(sub2(p[7], p[6]), sub2(p[8], p[7]));
  const tipFolded = len2(sub2(p[8], p[0])) < len2(sub2(p[6], p[0]));
  if (curlDeg > CURL_BEND_DEG_2D && tipFolded) return { curlDeg, state: "curled" };
  const palm = Math.max(len2(sub2(p[9], p[0])), len2(sub2(p[17], p[5])));
  if (palm > 0 && segImg / palm < MIN_SEGMENT_PALM_RATIO) return { curlDeg, state: "end-on" };
  return { curlDeg, state: "ok" };
}

/**
 * The thumb mark for an axis: beside the middle of base to joint, on `side`
 * (+1 = +normal), THUMB_MARK_EDGE_DISTANCES edge distances from the axis.
 * With a photo size the mark stays in the photo: the reach shortens along the
 * same side but never below 0.9 edge distances, so it never crosses the axis.
 */
export function thumbMarkPoint(
  base: Vec2,
  joint: Vec2,
  side: 1 | -1,
  edge: number,
  width?: number,
  height?: number,
): Vec2 {
  const { normal } = fingerImageFrame({ base, joint });
  const station: Vec2 = [(base[0] + joint[0]) / 2, (base[1] + joint[1]) / 2];
  const reach = THUMB_MARK_EDGE_DISTANCES * edge;
  const dx = normal[0] * side;
  const dy = normal[1] * side;
  let r = reach;
  if (width && height) {
    const maxT = (v: number, d: number, size: number) =>
      d > 0 ? (size - 1 - v) / d : d < 0 ? (0 - v) / d : Infinity;
    const limit = Math.min(maxT(station[0], dx, width), maxT(station[1], dy, height));
    r = Math.max(Math.min(reach, limit), Math.min(reach, 0.9 * edge));
  }
  return [round1(station[0] + dx * r), round1(station[1] + dy * r)];
}

/** Converts 21 landmarks in photo pixels to the app's stored marks for the index finger. */
export function marksFromLandmarks(points: readonly Vec2[], options: HandMarksOptions = {}): HandMarksResult {
  if (points.length < HAND_LANDMARK_COUNT) {
    throw new Error(`Expected ${HAND_LANDMARK_COUNT} hand landmarks, got ${points.length}.`);
  }
  const world = options.world && options.world.length >= HAND_LANDMARK_COUNT ? options.world : null;
  const base: Vec2 = [round1(points[LM.indexMcp][0]), round1(points[LM.indexMcp][1])];
  const joint: Vec2 = [round1(points[LM.indexPip][0]), round1(points[LM.indexPip][1])];
  const defaultEdge = defaultEdgeDistance(base, joint);

  let measuredEdge: number | null = null;
  if (world) {
    const scale = imageScaleFromWorld(points, world);
    const seg3 = len3(sub3(world[LM.indexPip], world[LM.indexMcp]));
    if (scale !== null && seg3 > 0) measuredEdge = EDGE_PER_SEGMENT * seg3 * scale;
  }
  const useMeasured = options.edges === "measured" && measuredEdge !== null;
  const edge = useMeasured ? (measuredEdge as number) : defaultEdge;

  const { side, confidence } = thumbSideOf(points);
  const thumb = thumbMarkPoint(base, joint, side, edge, options.width, options.height);

  const { state, curlDeg } = indexStateOf(points, world);
  return {
    curlDeg: Math.round(curlDeg),
    defaultEdge,
    indexState: state,
    indexVisible: state === "ok",
    marks: {
      base,
      edgeA: useMeasured ? round1(edge) : null,
      edgeB: useMeasured ? round1(edge) : null,
      joint,
      thumb,
    },
    measuredEdge,
    thumbSide: side,
    thumbSideConfidence: confidence,
  };
}

/** Landmark bounds in photo px, padded by `pad` of the larger side and clamped to the photo. */
export function landmarkBox(
  points: readonly Vec2[],
  width: number,
  height: number,
  pad = 0.08,
): { x: number; y: number; w: number; h: number } {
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
  const p = Math.max(x1 - x0, y1 - y0) * pad;
  x0 = Math.max(0, x0 - p);
  y0 = Math.max(0, y0 - p);
  x1 = Math.min(width, x1 + p);
  y1 = Math.min(height, y1 + p);
  return { h: Math.round(y1 - y0), w: Math.round(x1 - x0), x: Math.round(x0), y: Math.round(y0) };
}
