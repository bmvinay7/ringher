/**
 * The ring model of the app: one config for the live preview and, through
 * pipeline/assets/ring_frame.json, for the Blender final render.
 *
 * To use your own ring:
 * 1. Name the parts of your GLB by the ring-part convention (pipeline/RING_PARTS.md):
 *    a "ring" node for the frame (mm, hole axis X, screen +Z, side marker -Y) and
 *    ring_band, ring_bezel, ring_liner, ring_glass parts.
 * 2. Put the GLB in public/ring/ and set RING_MODEL_FILE below.
 * 3. Run `python3 pipeline/scripts/make_ring_local.py public/ring/<your file>.glb`.
 *    It writes the Blender ring files and ring-model.generated.ts.
 */
import { RING_FRAME } from "./ring-model.generated";

/** GLB file of the ring in public/ring/. */
export const RING_MODEL_FILE = "sample_ring.glb";

/** Node whose local frame is the ring frame. Without it, the scene root is used (metres). */
export const RING_FRAME_NODE = "ring";

export type RingPartKind = "steel" | "dark" | "glass";

/** Name prefixes of the ring parts (node, mesh or material name) and how each part renders. */
export const RING_PART_KINDS: readonly (readonly [string, RingPartKind])[] = [
  ["ring_band", "steel"],
  ["ring_bezel", "steel"],
  ["ring_liner", "dark"],
  ["ring_glass", "glass"],
];

export { RING_FRAME };
