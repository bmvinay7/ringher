// Many rings in one photo: pure helpers of the final render backend.
// No fs, no http: render-backend.mjs, electron/main.mjs and the tests import them.

export const MAX_RINGS = 6;

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isPose = (pose) => Boolean(pose?.ring_cad_to_camera_matrix_colmajor);

/** Image position of the ring centre of a pose (solve.projected.hole_centre), or null. */
export function ringCentre(pose) {
  const centre = pose?.solve?.projected?.hole_centre;
  return Array.isArray(centre) && centre.length === 2 && centre.every(isNumber) ? [centre[0], centre[1]] : null;
}

/**
 * Reads the rings of a POST /api/jobs body.
 * - `poses` (1 to 6 pose documents) wins over `pose`.
 * - Only `pose`: one ring, the present single ring job.
 * Returns { poses, multi } or { error }. `multi` is true for 2 or more rings; one ring in
 * `poses` takes the single ring path (same folder layout and files as a `pose` job).
 */
export function readJobPoses(body) {
  if (body?.poses !== undefined) {
    const poses = body.poses;
    if (!Array.isArray(poses)) return { error: "`poses` must be a list of 1 to 6 ring poses." };
    if (poses.length === 0) return { error: "The job has no ring. Send 1 to 6 ring poses." };
    if (poses.length > MAX_RINGS) {
      return { error: `The job has ${poses.length} rings. One photo can have ${MAX_RINGS} rings or fewer.` };
    }
    for (const [index, pose] of poses.entries()) {
      if (!isPose(pose)) return { error: `Ring pose ${index + 1} of ${poses.length} has no ring matrix.` };
      if (!ringCentre(pose)) return { error: `Ring pose ${index + 1} of ${poses.length} has no ring centre (solve.projected.hole_centre).` };
      const res = pose.res;
      if (!Array.isArray(res) || res.length !== 2 || !res.every(isNumber)) {
        return { error: `Ring pose ${index + 1} of ${poses.length} has no photo size (res).` };
      }
      if (res[0] !== poses[0].res[0] || res[1] !== poses[0].res[1]) {
        return { error: `Ring pose ${index + 1} is for ${res[0]} x ${res[1]} px, but ring pose 1 is for ${poses[0].res[0]} x ${poses[0].res[1]} px.` };
      }
    }
    return { multi: poses.length > 1, poses };
  }
  if (isPose(body?.pose)) return { multi: false, poses: [body.pose] };
  return { error: "The photo and the pose are required." };
}

/**
 * Render order: top of the image first (ring centre y), then left to right (x), then the
 * request order. A ring lower in the photo goes over a ring above it.
 * Returns the request indices (0 based) in render order.
 */
export function ringOrder(poses) {
  return poses
    .map((pose, index) => ({ centre: ringCentre(pose) ?? [0, 0], index }))
    .sort((a, b) => a.centre[1] - b.centre[1] || a.centre[0] - b.centre[0] || a.index - b.index)
    .map((item) => item.index);
}

/** Folder of ring k (1 based, render order) inside the job folder. */
export function ringFolderName(k) {
  if (!Number.isInteger(k) || k < 1 || k > MAX_RINGS) throw new Error(`No ring folder for ring ${k}.`);
  return `ring_${k}`;
}

/** Stage text of ring k of n. One ring keeps the present stage text. */
export function ringStage(k, n, stage) {
  return n > 1 ? `Ring ${k} of ${n}: ${stage}` : stage;
}

/** Job progress of ring k of n at the progress `p` (0 to 1) of that ring. */
export function ringProgress(k, n, p) {
  return n > 1 ? (k - 1 + Math.min(1, Math.max(0, p))) / n : p;
}

/** Ring name in an error or a note: "Ring 2 of 3 (at 812, 455 px)". */
export function ringLabel(k, n, pose) {
  const centre = ringCentre(pose);
  return `Ring ${k} of ${n}${centre ? ` (at ${Math.round(centre[0])}, ${Math.round(centre[1])} px)` : ""}`;
}

/**
 * Time limit for a job of n rings, for a caller that waits (Render all step, editor).
 * baseMs is the present limit of a one ring job; each further ring adds its share.
 */
export function jobTimeLimitMs(n, baseMs = 10 * 60 * 1000) {
  const count = Math.min(MAX_RINGS, Math.max(1, Number.isInteger(n) ? n : 1));
  return baseMs * count;
}
