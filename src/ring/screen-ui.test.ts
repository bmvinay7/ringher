import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  SCREEN_OFF,
  SCREEN_UI_CANVAS_MM,
  SCREEN_UI_WHITE_LINEAR,
  SCREEN_UIS,
  readScreenId,
  screenUiFile,
} from "./screen-ui";
import { labelHalfSizeMm, labelUvAt } from "./screen-label";

const root = path.resolve(__dirname, "../..");
const readManifest = (dir: string) => JSON.parse(fs.readFileSync(path.join(root, dir, "manifest.json"), "utf8"));

describe("screen UI", () => {
  it("matches the baked manifests of the live preview and the final render", () => {
    for (const dir of ["public/ring/ui", "pipeline/assets/ui"]) {
      const manifest = readManifest(dir);
      expect(manifest.canvas_mm).toEqual(SCREEN_UI_CANVAS_MM);
      expect(manifest.white_linear).toBe(SCREEN_UI_WHITE_LINEAR);
      expect(manifest.screens.map((s: { id: string; file: string }) => [s.id, s.file])).toEqual(
        SCREEN_UIS.map((s) => [s.id, s.file]),
      );
      for (const screen of SCREEN_UIS) expect(fs.existsSync(path.join(root, dir, screen.file))).toBe(true);
    }
  });

  it("reads unknown values as off", () => {
    expect(readScreenId("sample-clock")).toBe("sample-clock");
    expect(readScreenId("../etc")).toBe(SCREEN_OFF);
    expect(readScreenId(undefined)).toBe(SCREEN_OFF);
    expect(screenUiFile(SCREEN_OFF)).toBeNull();
    expect(readScreenId("custom:abc123-x")).toBe("custom:abc123-x");
    expect(readScreenId("custom:../x")).toBe(SCREEN_OFF);
  });

  it("matches the Blender screen pass label formulas (pipeline/scripts/screen_ui.py)", () => {
    // Same case evaluated with label_half_size / label_uv in screen_ui.py on the sample ring canvas:
    // (4.05, 2.7), (0.568123, 0.248938).
    const t = { fit: "fill" as const, offsetX: 0.1, offsetY: -0.05, rotationDeg: 30, scale: 0.6 };
    const [hw, hh] = labelHalfSizeMm(t, 1.5);
    expect(hw).toBeCloseTo(4.05, 3);
    expect(hh).toBeCloseTo(2.7, 3);
    const uv = labelUvAt([0.5, 1], t, 1.5);
    expect(uv?.[0]).toBeCloseTo(0.568123, 5);
    expect(uv?.[1]).toBeCloseTo(0.248938, 5);
  });
});
