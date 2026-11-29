/**
 * Ring pose solver: finger marks in image pixels become a ring matrix in
 * camera space.
 *
 * Conventions
 * - Image: pixels, x right, y down, origin top left.
 * - Camera: at the origin, looks down -Z, +Y up, pinhole.
 * - Ring frame (the "ring" node of the GLB, millimetres): hole axis X, hole
 *   centre RING_FRAME.holeCentreMm, screen faces +Z, side marker ("toggle") on -Y.
 *   See src/ring/ring-model.ts.
 * - Matrices are column-major (three.js / glTF order), ring-local mm to camera mm.
 */

import { RING_FRAME } from "./ring-model";
import { deformRingPoint, innerDiameterForUs, ringShiftMm } from "./ring-size";

export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];
export type Mat3 = readonly [Vec3, Vec3, Vec3]; // three columns

export const RING_HOLE_CENTRE_MM: Vec3 = RING_FRAME.holeCentreMm;
export const RING_INNER_DIAMETER_MM: number = RING_FRAME.innerDiameterMm;
export const RING_SCREEN_CENTRE_MM: Vec3 = RING_FRAME.screenCentreMm;
/** Side marker of the ring (the toggle side, -Y): it faces the thumb by default. */
export const RING_TOGGLE_MM: Vec3 = RING_FRAME.sideMarkerMm;

export type FingerMarks = Readonly<{
  /** Base knuckle of the index finger, image px. */
  base: Vec2;
  /** First joint of the index finger, image px. */
  joint: Vec2;
  /** Distance from the finger axis to the edge on the +normal side, image px. */
  edgeA: number;
  /** Distance from the finger axis to the edge on the -normal side, image px. */
  edgeB: number;
  /** A point on the thumb side of the finger, image px. */
  thumb: Vec2;
  /** Reverses the toggle side. The default keeps the toggle on the thumb side. */
  flipToggle?: boolean;
}>;

export type RingAdjust = Readonly<{
  /** Ring inner diameter divided by the finger width. */
  sizeFactor: number;
  /** Station along the segment, 0 = base knuckle, 1 = first joint. */
  station: number;
  /** Offsets in the finger frame, millimetres of the ring. */
  alongMm: number;
  acrossMm: number;
  liftMm: number;
  /** Rotations in the ring frame, degrees. */
  rollDeg: number;
  tiltDeg: number;
  twistDeg: number;
  /** US ring size (6 to 12). It sets the band size; the screen module stays the same. */
  ringSizeUs?: number;
}>;

export const DEFAULT_RING_ADJUST: RingAdjust = {
  acrossMm: 0,
  alongMm: 0,
  liftMm: 0,
  rollDeg: 0,
  sizeFactor: 0.85,
  station: 0.5,
  tiltDeg: 0,
  twistDeg: 0,
};

export type CameraSpec = Readonly<{
  width: number;
  height: number;
  /** Full-frame equivalent focal length (36 mm sensor width). */
  focalMmFf: number;
}>;

export type RingPose = Readonly<{
  /** Ring-local mm to camera mm, column-major 4x4. */
  matrix: readonly number[];
  /**
   * Finger frame, column-major 4x4: the snap pose plus the tilt (the finger
   * pitch), without roll, twist and the offsets. The holdout uses it.
   */
  fingerMatrix: readonly number[];
  /** +1 when ring +X points to the fingertip, -1 when it points to the knuckle. */
  tipSign: 1 | -1;
  /** The snap rotation before tilt, roll and twist (three columns, camera space). */
  baseRotation: Mat3;
  /** The full ring rotation (three columns, camera space). */
  rotation: Mat3;
  focalPx: number;
  fovVerticalDeg: number;
  stationPx: Vec2;
  fingerWidthPx: number;
  pxPerMm: number;
  depthMm: number;
  fingerAxisDeg: number;
  /** US ring size (0 = the CAD as built), the inner diameter, and the band shift from the CAD, mm. */
  ringSizeUs: number;
  innerDiameterMm: number;
  ringShiftMm: number;
  /** Unit image vector, perpendicular to the finger, toward the toggle. */
  toggleDirImg: Vec2;
  /** Unit image vector, perpendicular to the finger, toward the thumb mark. */
  thumbDirImg: Vec2;
  projected: Readonly<{ holeCentre: Vec2; screenCentre: Vec2; toggle: Vec2 }>;
}>;

const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale3 = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (a: Vec3): Vec3 => scale3(a, 1 / Math.hypot(a[0], a[1], a[2]));

function mulMat3(a: Mat3, b: Mat3): Mat3 {
  const col = (c: Vec3): Vec3 => applyMat3(a, c);
  return [col(b[0]), col(b[1]), col(b[2])];
}

function applyMat3(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0][0] * v[0] + m[1][0] * v[1] + m[2][0] * v[2],
    m[0][1] * v[0] + m[1][1] * v[1] + m[2][1] * v[2],
    m[0][2] * v[0] + m[1][2] * v[1] + m[2][2] * v[2],
  ];
}

const rad = (deg: number): number => (deg * Math.PI) / 180;

function rotX(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[1, 0, 0], [0, c, s], [0, -s, c]];
}
function rotY(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[c, 0, -s], [0, 1, 0], [s, 0, c]];
}
function rotZ(a: number): Mat3 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [[c, s, 0], [-s, c, 0], [0, 0, 1]];
}

function compose(rotation: Mat3, translation: Vec3): number[] {
  return [
    ...rotation[0], 0,
    ...rotation[1], 0,
    ...rotation[2], 0,
    ...translation, 1,
  ];
}

export function transformPoint(matrix: readonly number[], p: Vec3): Vec3 {
  return [
    matrix[0] * p[0] + matrix[4] * p[1] + matrix[8] * p[2] + matrix[12],
    matrix[1] * p[0] + matrix[5] * p[1] + matrix[9] * p[2] + matrix[13],
    matrix[2] * p[0] + matrix[6] * p[1] + matrix[10] * p[2] + matrix[14],
  ];
}

export function focalPx(camera: CameraSpec): number {
  return (camera.width * camera.focalMmFf) / 36;
}

/** Projects a camera-space point (mm) to image pixels. */
export function projectToImage(camera: CameraSpec, p: Vec3): Vec2 {
  const f = focalPx(camera);
  return [camera.width / 2 + (f * p[0]) / -p[2], camera.height / 2 - (f * p[1]) / -p[2]];
}

/**
 * Finger geometry in the image, shared by the solver and the canvas handles.
 * `normal` is the finger direction turned by +90 degrees in image space.
 */
export function fingerImageFrame(marks: Pick<FingerMarks, "base" | "joint">): {
  dir: Vec2;
  normal: Vec2;
  length: number;
} {
  const dx = marks.joint[0] - marks.base[0];
  const dy = marks.joint[1] - marks.base[1];
  const length = Math.hypot(dx, dy) || 1;
  const dir: Vec2 = [dx / length, dy / length];
  return { dir, length, normal: [-dir[1], dir[0]] };
}

export function solveRingPose(
  marks: FingerMarks,
  adjust: RingAdjust,
  camera: CameraSpec,
): RingPose {
  const f = focalPx(camera);
  const { dir, normal } = fingerImageFrame(marks);

  // Station: on the marked axis, then centred between the two finger edges.
  const edgeShift = (marks.edgeA - marks.edgeB) / 2;
  const station: Vec2 = [
    marks.base[0] + (marks.joint[0] - marks.base[0]) * adjust.station + normal[0] * edgeShift,
    marks.base[1] + (marks.joint[1] - marks.base[1]) * adjust.station + normal[1] * edgeShift,
  ];
  const fingerWidthPx = Math.max(1e-3, marks.edgeA + marks.edgeB);

  // Scale: ring inner diameter = sizeFactor x finger width. The depth follows.
  // No size (older poses): the ring model exactly as built.
  const ringSizeUs = adjust.ringSizeUs ?? 0;
  const innerDiameterMm = ringSizeUs > 0 ? innerDiameterForUs(ringSizeUs) : RING_INNER_DIAMETER_MM;
  const shift = ringSizeUs > 0 ? ringShiftMm(ringSizeUs) : 0;
  const pxPerMm = (fingerWidthPx * adjust.sizeFactor) / innerDiameterMm;
  const depthMm = f / pxPerMm;

  // Thumb side: the image perpendicular that points to the thumb mark.
  const toThumb: Vec2 = [marks.thumb[0] - station[0], marks.thumb[1] - station[1]];
  const side = normal[0] * toThumb[0] + normal[1] * toThumb[1] < 0 ? -1 : 1;
  const thumbDirImg: Vec2 = [normal[0] * side, normal[1] * side];
  const toggleSide = marks.flipToggle ? -1 : 1;
  const toggleDirImg: Vec2 = [thumbDirImg[0] * toggleSide, thumbDirImg[1] * toggleSide];

  // Camera frame vectors: image (u, v) maps to (u, -v, 0).
  const axis: Vec3 = norm3([dir[0], -dir[1], 0]); // toward the fingertip
  const toToggle: Vec3 = norm3([toggleDirImg[0], -toggleDirImg[1], 0]);
  const yc: Vec3 = scale3(toToggle, -1); // ring -Y (toggle) points to the thumb
  let xc: Vec3 = axis;
  let zc: Vec3 = cross3(xc, yc);
  if (zc[2] < 0) {
    xc = scale3(axis, -1); // keep the screen (+Z) toward the camera
    zc = cross3(xc, yc);
  }
  const tipSign = xc[0] * axis[0] + xc[1] * axis[1] + xc[2] * axis[2] >= 0 ? 1 : -1;
  const base: Mat3 = [xc, yc, zc];

  // Fine rotations, applied in the ring's own frame in one fixed order.
  // tilt: + brings the fingertip end toward the camera.
  // roll: + turns the screen toward the toggle side.
  // twist: about the screen normal.
  const fingerRotation = mulMat3(base, rotY(rad(-tipSign * adjust.tiltDeg)));
  const rotation = mulMat3(
    mulMat3(fingerRotation, rotX(rad(adjust.rollDeg))),
    rotZ(rad(adjust.twistDeg)),
  );

  // Position: the hole centre sits on the camera ray through the station.
  const anchor: Vec3 = [
    ((station[0] - camera.width / 2) / f) * depthMm,
    (-(station[1] - camera.height / 2) / f) * depthMm,
    -depthMm,
  ];
  // Offsets in the finger frame: along the fingertip, toward the thumb, off the finger.
  const offset = add3(
    add3(scale3(axis, adjust.alongMm), scale3(norm3([thumbDirImg[0], -thumbDirImg[1], 0]), adjust.acrossMm)),
    scale3(zc, adjust.liftMm),
  );
  const centre = add3(anchor, offset);
  const translation = add3(centre, scale3(applyMat3(rotation, RING_HOLE_CENTRE_MM), -1));
  const fingerTranslation = add3(
    anchor,
    scale3(applyMat3(fingerRotation, RING_HOLE_CENTRE_MM), -1),
  );

  const matrix = compose(rotation, translation);
  const project = (p: Vec3): Vec2 => projectToImage(camera, transformPoint(matrix, p));

  return {
    baseRotation: base,
    rotation,
    depthMm,
    fingerAxisDeg: (Math.atan2(dir[1], dir[0]) * 180) / Math.PI,
    fingerMatrix: compose(fingerRotation, fingerTranslation),
    fingerWidthPx,
    focalPx: f,
    fovVerticalDeg: (2 * Math.atan(camera.height / 2 / f) * 180) / Math.PI,
    matrix,
    projected: {
      holeCentre: project(RING_HOLE_CENTRE_MM),
      screenCentre: project(deformRingPoint(RING_SCREEN_CENTRE_MM, shift)),
      toggle: project(deformRingPoint(RING_TOGGLE_MM, shift)),
    },
    pxPerMm,
    innerDiameterMm,
    ringShiftMm: shift,
    ringSizeUs,
    stationPx: station,
    thumbDirImg,
    tipSign,
    toggleDirImg,
  };
}

// ---------------------------------------------------------------------------
// 3D rotation of the ring on the canvas (rotation rings and free rotation)

/** Rotation by `angle` radians about the unit `axis` (camera space), as three columns. */
export function axisAngle(axis: Vec3, angle: number): Mat3 {
  const [x, y, z] = norm3(axis);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [
    [t * x * x + c, t * x * y + s * z, t * x * z - s * y],
    [t * x * y - s * z, t * y * y + c, t * y * z + s * x],
    [t * x * z + s * y, t * y * z - s * x, t * z * z + c],
  ];
}

export function multiplyRotations(a: Mat3, b: Mat3): Mat3 {
  return mulMat3(a, b);
}

function transpose3(m: Mat3): Mat3 {
  return [
    [m[0][0], m[1][0], m[2][0]],
    [m[0][1], m[1][1], m[2][1]],
    [m[0][2], m[1][2], m[2][2]],
  ];
}

/**
 * Tilt, roll and twist (degrees) that give the ring rotation `target`.
 * The solver builds base x Ry(-tipSign x tilt) x Rx(roll) x Rz(twist), so this
 * is a Y-X-Z decomposition of base^T x target. Roll is in -90..90.
 */
export function anglesForRotation(
  pose: Pick<RingPose, "baseRotation" | "tipSign">,
  target: Mat3,
  near?: { tiltDeg: number; rollDeg: number; twistDeg: number },
): { tiltDeg: number; rollDeg: number; twistDeg: number } {
  const m = mulMat3(transpose3(pose.baseRotation), target);
  // m[column][row]
  const at = (row: number, column: number) => m[column][row];
  const roll = Math.asin(Math.max(-1, Math.min(1, -at(1, 2))));
  const yaw = Math.atan2(at(0, 2), at(2, 2));
  const twist = Math.atan2(at(1, 0), at(1, 1));
  const deg = (r: number) => (r * 180) / Math.PI;
  const tilt = -deg(yaw) * pose.tipSign;
  const wrap = (d: number) => (d > 180 ? d - 360 : d < -180 ? d + 360 : d);
  const first = { rollDeg: deg(roll), tiltDeg: wrap(tilt === 0 ? 0 : tilt), twistDeg: wrap(deg(twist)) };
  if (!near) return first;
  // The same rotation has a second set of angles: tilt + 180, 180 - roll, twist + 180.
  // Keep the set nearest to the angles at the start of the drag, so the sliders do not jump.
  const second = {
    rollDeg: wrap(180 - first.rollDeg),
    tiltDeg: wrap(first.tiltDeg + 180),
    twistDeg: wrap(first.twistDeg + 180),
  };
  const gap = (a: number, b: number) => Math.abs(wrap(a - b));
  const cost = (x: typeof first) => gap(x.rollDeg, near.rollDeg) + gap(x.tiltDeg, near.tiltDeg) + gap(x.twistDeg, near.twistDeg);
  return cost(second) < cost(first) ? second : first;
}
