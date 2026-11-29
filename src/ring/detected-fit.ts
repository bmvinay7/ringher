/**
 * Fit values for a ring placed from a detected hand.
 *
 * The pose solver keeps the screen normal parallel to the camera axis. For a
 * finger far from the image centre (for example the outer panel of a sheet
 * made of several photos) the screen then sits a few millimetres nearer the
 * camera than the finger axis and its projection slides outward, off the
 * finger centre: 19 px on the open hand of the 3-panel sheet at 50 mm. A
 * detected ring starts with a roll that turns the screen to face the camera
 * along the ray through the ring centre, so the screen sits over the measured
 * finger centre. Hand-placed marks keep roll 0.
 */

import { solveRingPose, type CameraSpec, type FingerMarks, type RingAdjust } from "./pose";

/** The start roll never goes past this, degrees. */
export const MAX_FACE_CAMERA_ROLL_DEG = 25;

/** Roll (degrees) that turns the screen normal toward the camera along the ray through the ring centre. */
export function faceCameraRollDeg(marks: FingerMarks, adjust: RingAdjust, camera: CameraSpec): number {
  const pose = solveRingPose(marks, { ...adjust, rollDeg: 0, twistDeg: 0 }, camera);
  const f = pose.focalPx;
  const [sx, sy] = pose.stationPx;
  const ray = [(sx - camera.width / 2) / f, -(sy - camera.height / 2) / f, -1];
  const l = Math.hypot(ray[0], ray[1], ray[2]);
  const toCamera = [-ray[0] / l, -ray[1] / l, -ray[2] / l];
  // Columns of the rotation without roll and twist: ring Y and ring Z in camera space.
  const [, y, z] = pose.rotation;
  const a = toCamera[0] * y[0] + toCamera[1] * y[1] + toCamera[2] * y[2];
  const b = toCamera[0] * z[0] + toCamera[1] * z[1] + toCamera[2] * z[2];
  // Rx(roll) turns ring Z into -sin(roll) Y + cos(roll) Z.
  const roll = (Math.atan2(-a, b) * 180) / Math.PI;
  const clamped = Math.max(-MAX_FACE_CAMERA_ROLL_DEG, Math.min(MAX_FACE_CAMERA_ROLL_DEG, roll));
  return Math.round(clamped * 10) / 10;
}
