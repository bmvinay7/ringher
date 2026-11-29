import fs from "node:fs";
import path from "node:path";
import { NodeIO, type Node } from "@gltf-transform/core";
import { describe, expect, it } from "vitest";

import { RING_FRAME, RING_FRAME_NODE, RING_MODEL_FILE, RING_PART_KINDS } from "./ring-model";

const root = path.resolve(__dirname, "../..");
const assets = path.join(root, "pipeline", "assets");
const frameJson = JSON.parse(fs.readFileSync(path.join(assets, "ring_frame.json"), "utf8"));
const parts: { name: string; part: string; bbox_mm: number[][] }[] = JSON.parse(
  fs.readFileSync(path.join(assets, "ring_local.json"), "utf8"),
);

type M4 = number[];
const mul = (a: M4, b: M4): M4 => {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) for (let k = 0; k < 4; k += 1) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
};
const worldOf = (node: Node): M4 => {
  const parent = node.getParentNode();
  const local = [...node.getMatrix()];
  return parent ? mul(worldOf(parent), local) : local;
};

describe("ring model", () => {
  it("the app config matches pipeline/assets/ring_frame.json (Blender side)", () => {
    expect(RING_FRAME.holeCentreMm).toEqual(frameJson.hole_centre_mm);
    expect(RING_FRAME.innerDiameterMm).toBeCloseTo(frameJson.inner_diameter_mm, 6);
    expect(RING_FRAME.screenBoundsMm).toEqual(frameJson.screen.bounds_mm);
    expect(RING_FRAME.screenCentreMm).toEqual(frameJson.screen.centre_mm);
    expect(RING_FRAME.bandHalfWidthMm).toBeCloseTo(frameJson.band_half_width_mm, 6);
    expect(fs.existsSync(path.join(root, "public", "ring", RING_MODEL_FILE))).toBe(true);
  });

  // Frame parity for the shipped ring. Limits: it expects every mesh to be a named ring part and the
  // "ring" node to have no rotation (true for the sample ring); relax it for other GLB files.
  it("the GLB seen in the ring frame gives the same part boxes as ring_local (frame parity)", async () => {
    const document = await new NodeIO().read(path.join(root, "public", "ring", RING_MODEL_FILE));
    const nodes = document.getRoot().listNodes();
    const frame = nodes.find((node) => node.getName().toLowerCase() === RING_FRAME_NODE);
    expect(frame).toBeDefined();
    const frameWorld = worldOf(frame as Node);
    // ring frame scale is uniform here (0.001), so the inverse is a scale and a translation
    const scale = Math.hypot(frameWorld[0], frameWorld[1], frameWorld[2]);
    for (const node of nodes) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const entry = parts.find((part) => part.name === node.getName());
      const kind = RING_PART_KINDS.find(([prefix]) => node.getName().startsWith(prefix));
      expect(kind, node.getName()).toBeDefined();
      expect(entry, node.getName()).toBeDefined();
      const world = worldOf(node);
      const lo = [Infinity, Infinity, Infinity];
      const hi = [-Infinity, -Infinity, -Infinity];
      for (const primitive of mesh.listPrimitives()) {
        const position = primitive.getAttribute("POSITION");
        if (!position) continue;
        const p: number[] = [];
        for (let index = 0; index < position.getCount(); index += 1) {
          position.getElement(index, p);
          for (let axis = 0; axis < 3; axis += 1) {
            const w = world[axis] * p[0] + world[4 + axis] * p[1] + world[8 + axis] * p[2] + world[12 + axis];
            const local = (w - frameWorld[12 + axis]) / scale;
            lo[axis] = Math.min(lo[axis], local);
            hi[axis] = Math.max(hi[axis], local);
          }
        }
      }
      for (let axis = 0; axis < 3; axis += 1) {
        expect(lo[axis]).toBeCloseTo(entry!.bbox_mm[0][axis], 3);
        expect(hi[axis]).toBeCloseTo(entry!.bbox_mm[1][axis], 3);
      }
    }
  });
});
