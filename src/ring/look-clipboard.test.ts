import { describe, expect, it } from "vitest";

import {
  buildLookClipboard,
  isLookTarget,
  LOOK_CLIPBOARD_KEY,
  LOOK_TARGETS,
  lookPatch,
  parseLookClipboard,
  readLookClipboard,
  writeLookClipboard,
} from "./look-clipboard";
import { RING_TARGETS } from "./ring-targets";

function memoryStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    clear: () => data.clear(),
    data,
    getItem: (key) => data.get(key) ?? null,
    key: () => null,
    get length() {
      return data.size;
    },
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
}

describe("look targets", () => {
  it("come from RING_TARGETS with the four prefixes", () => {
    const expected = Object.values(RING_TARGETS).filter((t) => /^(look|light|material|match)\./.test(t));
    expect([...LOOK_TARGETS].sort()).toEqual([...expected].sort());
    expect(LOOK_TARGETS).toContain(RING_TARGETS.finish);
    expect(LOOK_TARGETS).toContain(RING_TARGETS.keyAngle);
    expect(LOOK_TARGETS).toContain(RING_TARGETS.roughness);
    expect(LOOK_TARGETS).toContain(RING_TARGETS.gain);
  });

  it("leave out fit, marks, source, screen and final values", () => {
    for (const target of [
      RING_TARGETS.station,
      RING_TARGETS.size,
      RING_TARGETS.marks,
      RING_TARGETS.flipToggle,
      RING_TARGETS.photo,
      RING_TARGETS.focal,
      RING_TARGETS.screenUi,
      RING_TARGETS.screenScale,
      RING_TARGETS.showFinal,
      RING_TARGETS.finalResults,
    ]) {
      expect(isLookTarget(target)).toBe(false);
    }
  });
});

describe("build and parse", () => {
  const values = {
    [RING_TARGETS.finish]: "eclipse",
    [RING_TARGETS.keyAngle]: 40,
    [RING_TARGETS.roughness]: 0.2,
    [RING_TARGETS.station]: 0.5,
    [RING_TARGETS.gain]: Number.NaN,
  };

  it("keeps only look values", () => {
    const clip = buildLookClipboard(values, "hand.jpg", new Date("2026-11-28T10:00:00Z"));
    expect(clip).toEqual({
      copiedAt: "2026-11-28T10:00:00.000Z",
      from: "hand.jpg",
      values: { [RING_TARGETS.finish]: "eclipse", [RING_TARGETS.keyAngle]: 40, [RING_TARGETS.roughness]: 0.2 },
      version: 1,
    });
  });

  it("round trips through storage", () => {
    const storage = memoryStorage();
    const clip = buildLookClipboard(values, "hand.jpg");
    expect(writeLookClipboard(clip, storage)).toBe(true);
    expect(storage.data.has(LOOK_CLIPBOARD_KEY)).toBe(true);
    expect(readLookClipboard(storage)).toEqual(clip);
  });

  it("rejects empty, broken and unknown data", () => {
    expect(parseLookClipboard(null)).toBeNull();
    expect(parseLookClipboard("")).toBeNull();
    expect(parseLookClipboard("{oops")).toBeNull();
    expect(parseLookClipboard("[]")).toBeNull();
    expect(parseLookClipboard(JSON.stringify({ values: { "light.keyAngle": 1 }, version: 2 }))).toBeNull();
    expect(parseLookClipboard(JSON.stringify({ values: { "fit.station": 1 }, version: 1 }))).toBeNull();
  });

  it("drops unknown targets and bad values when parsing", () => {
    const raw = JSON.stringify({
      copiedAt: "x",
      from: "a",
      values: { "fit.station": 0.3, "light.keyAngle": 10, "light.keyHeight": { a: 1 }, "material.nope": 1 },
      version: 1,
    });
    expect(parseLookClipboard(raw)?.values).toEqual({ "light.keyAngle": 10 });
  });

  it("survives a storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(readLookClipboard(broken)).toBeNull();
    expect(writeLookClipboard(buildLookClipboard(values, "a"), broken)).toBe(false);
    expect(readLookClipboard(null)).toBeNull();
  });
});

describe("lookPatch", () => {
  const current = {
    [RING_TARGETS.finish]: "mercury",
    [RING_TARGETS.keyAngle]: 0,
    [RING_TARGETS.roughness]: 0.1,
  };

  it("accepts values of the same type as the current value", () => {
    const patch = lookPatch(
      {
        copiedAt: "",
        from: "",
        values: { [RING_TARGETS.finish]: "amber", [RING_TARGETS.keyAngle]: 55, [RING_TARGETS.roughness]: "rough" },
        version: 1,
      },
      current,
    );
    expect(patch.values).toEqual({ [RING_TARGETS.finish]: "amber", [RING_TARGETS.keyAngle]: 55 });
    expect(patch.skipped).toEqual([RING_TARGETS.roughness]);
  });

  it("skips an unknown finish and targets with no current value", () => {
    const patch = lookPatch(
      {
        copiedAt: "",
        from: "",
        values: { [RING_TARGETS.finish]: "gold", [RING_TARGETS.gain]: 1.2 },
        version: 1,
      },
      current,
    );
    expect(patch.values).toEqual({});
    expect([...patch.skipped].sort()).toEqual([RING_TARGETS.finish, RING_TARGETS.gain].sort());
  });
});
