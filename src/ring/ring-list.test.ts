import { describe, expect, it } from "vitest";

import {
  MAX_RINGS,
  PER_RING_TARGETS,
  addRingCommand,
  duplicateRingCommand,
  mapAllRingMarks,
  readRings,
  removeRingCommand,
  selectRingCommand,
  valuesForRing,
  type RingsDoc,
} from "./ring-list";
import { EMPTY_MARKS, type StoredMarks } from "./ring-state";
import { RING_TARGETS } from "./ring-targets";

type Values = Record<string, unknown>;

const PHOTO = "hand.jpg";
const MARKS_A: StoredMarks = { base: [10, 20], edgeA: 4, edgeB: 5, joint: [10, 80], thumb: [40, 30] };
const MARKS_B: StoredMarks = { base: [200, 20], edgeA: null, edgeB: null, joint: [210, 90], thumb: [240, 30] };

function oldProject(): Values {
  return {
    "fit.across": 0.5,
    "fit.along": 1,
    "fit.lift": 0,
    "fit.ringSize": "10",
    "fit.roll": 3,
    "fit.size": 0.9,
    "fit.station": 0.4,
    "fit.tilt": 2,
    "fit.twist": -4,
    "finger.flipToggle": true,
    "light.keyAngle": 30,
    "light.keyHeight": 40,
    "look.finish": "amber",
    [RING_TARGETS.marks]: { [PHOTO]: MARKS_A, "other.jpg": MARKS_B },
  };
}

/** Applies a controls.apply command the way the reducer does for these targets. */
function apply(values: Values, command: ReturnType<typeof selectRingCommand>): Values {
  expect(command).not.toBeNull();
  if (!command || command.type !== "controls.apply") throw new Error("not a controls.apply");
  expect(command.history).toBe("record");
  return { ...values, ...command.values };
}

function perRing(values: Values): Values {
  return Object.fromEntries(PER_RING_TARGETS.map((target) => [target, values[target]]));
}

describe("ring list", () => {
  it("reads an old project as one ring r1 and writes nothing", () => {
    const values = oldProject();
    const doc = readRings(values, PHOTO);
    expect(doc.active).toBe("r1");
    expect(doc.rings).toHaveLength(1);
    expect(doc.rings[0]).toEqual({ id: "r1", marks: MARKS_A, values: perRing(values) });
    expect(values[RING_TARGETS.rings]).toBeUndefined();
  });

  it("puts the flat values over the stale active entry", () => {
    let values = apply(oldProject(), addRingCommand(oldProject(), PHOTO, MARKS_B));
    // The user moves the active ring (r2) with the flat controls only.
    values = { ...values, "fit.station": 0.77, [RING_TARGETS.marks]: { [PHOTO]: MARKS_A } };
    const doc = readRings(values, PHOTO);
    const active = doc.rings.find((ring) => ring.id === doc.active);
    expect(doc.active).toBe("r2");
    expect(active?.values["fit.station"]).toBe(0.77);
    expect(active?.marks).toEqual(MARKS_A);
    // The stored entry is stale, the read is not.
    const stored = values[RING_TARGETS.rings] as RingsDoc;
    expect(stored.rings[1].values["fit.station"]).toBe(0.5);
  });

  it("swaps A to B to A and gets the same values back", () => {
    const start = oldProject();
    let values = apply(start, addRingCommand(start, PHOTO, MARKS_B));
    expect(readRings(values, PHOTO).active).toBe("r2");
    // New ring: default fit, toggle not flipped, the current key light, the given marks.
    expect(values["fit.station"]).toBe(0.5);
    expect(values["fit.size"]).toBe(0.85);
    expect(values["fit.ringSize"]).toBe("9");
    expect(values["finger.flipToggle"]).toBe(false);
    expect(values["light.keyAngle"]).toBe(30);
    expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO]).toEqual(MARKS_B);
    // Edit ring B, then go to A and back to B.
    values = { ...values, "fit.twist": 12, "light.keyHeight": 55 };
    const bValues = perRing(values);
    values = apply(values, selectRingCommand(values, PHOTO, "r1"));
    expect(perRing(values)).toEqual(perRing(start));
    expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO]).toEqual(MARKS_A);
    expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)["other.jpg"]).toEqual(MARKS_B);
    values = apply(values, selectRingCommand(values, PHOTO, "r2"));
    expect(perRing(values)).toEqual(bValues);
    expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO]).toEqual(MARKS_B);
    // Shared values never change.
    expect(values["look.finish"]).toBe("amber");
  });

  it("gives select commands one label and history group", () => {
    const values = apply(oldProject(), addRingCommand(oldProject(), PHOTO));
    const command = selectRingCommand(values, PHOTO, "r1");
    expect(command).toMatchObject({ history: "record", historyGroup: "ring-select", label: "Select ring" });
    expect(selectRingCommand(values, PHOTO, "r2")).toBeNull();
    expect(selectRingCommand(values, PHOTO, "r9")).toBeNull();
  });

  it("returns null for add at MAX_RINGS", () => {
    let values: Values = oldProject();
    for (let count = 1; count < MAX_RINGS; count += 1) values = apply(values, addRingCommand(values, PHOTO));
    expect(readRings(values, PHOTO).rings).toHaveLength(MAX_RINGS);
    expect(addRingCommand(values, PHOTO)).toBeNull();
    expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO]).toEqual(EMPTY_MARKS);
  });

  it("returns null for removing the last ring", () => {
    expect(removeRingCommand(oldProject(), PHOTO, "r1")).toBeNull();
    const values = apply(oldProject(), addRingCommand(oldProject(), PHOTO));
    expect(removeRingCommand(values, PHOTO, "r7")).toBeNull();
  });

  it("makes the neighbour active when the active ring goes", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO, MARKS_B)); // r2
    values = { ...values, "fit.twist": 21 };
    values = apply(values, addRingCommand(values, PHOTO)); // r3
    values = apply(values, selectRingCommand(values, PHOTO, "r2"));
    expect(values["fit.twist"]).toBe(21);
    // Remove r2 (active, in the middle): the next ring r3 becomes active.
    values = apply(values, removeRingCommand(values, PHOTO, "r2"));
    let doc = readRings(values, PHOTO);
    expect(doc.rings.map((ring) => ring.id)).toEqual(["r1", "r3"]);
    expect(doc.active).toBe("r3");
    expect(values["fit.twist"]).toBe(0);
    // Remove r3 (active, last): the ring before it becomes active.
    values = apply(values, removeRingCommand(values, PHOTO, "r3"));
    doc = readRings(values, PHOTO);
    expect(doc.active).toBe("r1");
    expect(perRing(values)).toEqual(perRing(oldProject()));
  });

  it("removes an inactive ring without a change of the flat values", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO, MARKS_B));
    const before = perRing(values);
    values = apply(values, removeRingCommand(values, PHOTO, "r1"));
    expect(perRing(values)).toEqual(before);
    expect(readRings(values, PHOTO).rings.map((ring) => ring.id)).toEqual(["r2"]);
  });

  it("never reuses an id in one doc", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO)); // r2
    values = apply(values, addRingCommand(values, PHOTO)); // r3
    values = apply(values, removeRingCommand(values, PHOTO, "r3"));
    values = apply(values, addRingCommand(values, PHOTO));
    expect(readRings(values, PHOTO).rings.map((ring) => ring.id)).toEqual(["r1", "r2", "r4"]);
  });

  it("gives the values of one ring with valuesForRing", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO, MARKS_B));
    const doc = readRings(values, PHOTO);
    const ringA = valuesForRing(values, doc, "r1");
    expect(perRing(ringA)).toEqual(perRing(oldProject()));
    expect((ringA[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO]).toEqual(MARKS_A);
    expect(ringA["look.finish"]).toBe("amber");
  });

  it("maps the marks of every ring with mapAllRingMarks", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO, MARKS_B));
    const doc = readRings(values, PHOTO);
    const shift = (marks: StoredMarks): StoredMarks => ({
      ...marks,
      base: marks.base ? [marks.base[0] + 1, marks.base[1]] : null,
    });
    const moved = mapAllRingMarks(doc, "hand_turned.jpg", shift);
    expect(moved.photo).toBe("hand_turned.jpg");
    expect(moved.active).toBe(doc.active);
    expect(moved.rings.map((ring) => ring.marks.base)).toEqual([
      [11, 20],
      [201, 20],
    ]);
    // The moved doc is read for the new photo name.
    const next = { ...values, [RING_TARGETS.rings]: moved, [RING_TARGETS.marks]: { "hand_turned.jpg": shift(MARKS_B) } };
    expect(readRings(next, "hand_turned.jpg").rings).toHaveLength(2);
  });

  it("ignores a doc for another photo name", () => {
    let values: Values = oldProject();
    values = apply(values, addRingCommand(values, PHOTO, MARKS_B));
    const other = { ...values, [RING_TARGETS.marks]: { "new.jpg": MARKS_A } };
    const doc = readRings(other, "new.jpg");
    expect(doc.rings).toHaveLength(1);
    expect(doc.rings[0]).toMatchObject({ id: "r1", marks: MARKS_A });
  });

  it("ignores a bad doc", () => {
    for (const bad of [null, {}, [], { version: 2, photo: PHOTO, active: "r1", rings: [] }, { version: 1, photo: PHOTO, rings: "x" }]) {
      const doc = readRings({ ...oldProject(), [RING_TARGETS.rings]: bad }, PHOTO);
      expect(doc.rings.map((ring) => ring.id)).toEqual(["r1"]);
    }
  });

  describe("duplicate ring", () => {
    const SIZE = { height: 400, width: 300 };
    const marksOf = (values: Values): StoredMarks => (values[RING_TARGETS.marks] as Record<string, StoredMarks>)[PHOTO];

    it("copies the active ring values and marks, moved one finger width away from the thumb", () => {
      const start = oldProject();
      const command = duplicateRingCommand(start, PHOTO, SIZE);
      expect(command).toMatchObject({ history: "record", label: "Duplicate ring", type: "controls.apply" });
      const values = apply(start, command);
      const doc = readRings(values, PHOTO);
      expect(doc.rings.map((ring) => ring.id)).toEqual(["r1", "r2"]);
      expect(doc.active).toBe("r2");
      // All per-ring values are the same as the source.
      expect(perRing(values)).toEqual(perRing(start));
      // Finger axis is vertical, the thumb is at +x: the copy moves edgeA + edgeB = 9 px to -x.
      expect(marksOf(values)).toEqual({ base: [1, 20], edgeA: 4, edgeB: 5, joint: [1, 80], thumb: [31, 30] });
      // Shared values and other photos stay as they were.
      expect(values["look.finish"]).toBe("amber");
      expect((values[RING_TARGETS.marks] as Record<string, StoredMarks>)["other.jpg"]).toEqual(MARKS_B);
    });

    it("leaves the source ring unchanged", () => {
      const start = oldProject();
      const values = apply(start, duplicateRingCommand(start, PHOTO, SIZE));
      const source = readRings(values, PHOTO).rings.find((ring) => ring.id === "r1");
      expect(source).toEqual({ id: "r1", marks: MARKS_A, values: perRing(start) });
      const back = apply(values, selectRingCommand(values, PHOTO, "r1"));
      expect(perRing(back)).toEqual(perRing(start));
      expect(marksOf(back)).toEqual(MARKS_A);
    });

    it("copies a ring that is not active when an id is given", () => {
      let values: Values = oldProject();
      values = apply(values, addRingCommand(values, PHOTO, MARKS_B)); // r2 active, default values
      values = apply(values, duplicateRingCommand(values, PHOTO, SIZE, "r1"));
      const doc = readRings(values, PHOTO);
      expect(doc.active).toBe("r3");
      expect(perRing(values)).toEqual(perRing(oldProject()));
    });

    it("gives a new id that is never reused", () => {
      let values: Values = oldProject();
      values = apply(values, addRingCommand(values, PHOTO, MARKS_B)); // r2
      values = apply(values, removeRingCommand(values, PHOTO, "r2"));
      values = apply(values, duplicateRingCommand(values, PHOTO, SIZE));
      expect(readRings(values, PHOTO).rings.map((ring) => ring.id)).toEqual(["r1", "r3"]);
    });

    it("clamps the move inside the photo and keeps the marks rigid", () => {
      const edge: StoredMarks = { base: [3, 20], edgeA: 10, edgeB: 10, joint: [3, 80], thumb: [45, 30] };
      const start = { ...oldProject(), [RING_TARGETS.marks]: { [PHOTO]: edge } };
      const values = apply(start, duplicateRingCommand(start, PHOTO, { height: 100, width: 50 }));
      const moved = marksOf(values);
      for (const p of [moved.base, moved.joint, moved.thumb]) {
        expect(p![0]).toBeGreaterThanOrEqual(0);
        expect(p![0]).toBeLessThanOrEqual(50);
      }
      // No room for a full width on either side: the side with more room (toward the thumb, 5 px) wins.
      expect(moved).toEqual({ base: [8, 20], edgeA: 10, edgeB: 10, joint: [8, 80], thumb: [50, 30] });
    });

    it("goes to the other side when the away side has no room", () => {
      const edge: StoredMarks = { base: [3, 20], edgeA: 10, edgeB: 10, joint: [3, 80], thumb: [40, 30] };
      const start = { ...oldProject(), [RING_TARGETS.marks]: { [PHOTO]: edge } };
      const values = apply(start, duplicateRingCommand(start, PHOTO, SIZE));
      expect(marksOf(values).base).toEqual([23, 20]);
    });

    it("does not put a second copy on top of the first", () => {
      let values: Values = oldProject();
      values = apply(values, duplicateRingCommand(values, PHOTO, SIZE)); // r2 at x 1
      values = apply(values, duplicateRingCommand(values, PHOTO, SIZE)); // copy of r2
      const centres = readRings(values, PHOTO).rings.map((ring) => ring.marks.base![0]);
      expect(new Set(centres).size).toBe(3);
    });

    it("returns null at MAX_RINGS, without a photo, and without complete marks", () => {
      let values: Values = oldProject();
      for (let count = 1; count < MAX_RINGS; count += 1) values = apply(values, duplicateRingCommand(values, PHOTO, SIZE));
      expect(readRings(values, PHOTO).rings).toHaveLength(MAX_RINGS);
      expect(duplicateRingCommand(values, PHOTO, SIZE)).toBeNull();
      expect(duplicateRingCommand(oldProject(), "", SIZE)).toBeNull();
      expect(duplicateRingCommand(oldProject(), PHOTO, null)).toBeNull();
      const noMarks = { ...oldProject(), [RING_TARGETS.marks]: {} };
      expect(duplicateRingCommand(noMarks, PHOTO, SIZE)).toBeNull();
      const partial = { ...oldProject(), [RING_TARGETS.marks]: { [PHOTO]: { ...MARKS_A, thumb: null } } };
      expect(duplicateRingCommand(partial, PHOTO, SIZE)).toBeNull();
      expect(duplicateRingCommand(oldProject(), PHOTO, SIZE, "r9")).toBeNull();
    });
  });
});
