import type { ToolcraftCommand } from "@/toolcraft/runtime/state/types";

import type { Vec2 } from "./pose";
import { LIGHT_DEFAULTS } from "./ring-look";
import {
  defaultEdgeDistance,
  EMPTY_MARKS,
  normalizeStoredMarks,
  readAdjust,
  readMarksStore,
  readStoredMarks,
  type StoredMarks,
} from "./ring-state";
import { RING_TARGETS } from "./ring-targets";

/**
 * Many rings in one photo. The flat values (fit, flip, key angle and height,
 * and the marks of the photo) are always the active ring. `rings.doc` keeps
 * the list; the entry of the active ring can be stale, so every read puts the
 * flat values over it.
 */

export const MAX_RINGS = 6;
export const PER_RING_TARGETS = [
  "fit.station",
  "fit.across",
  "fit.along",
  "fit.lift",
  "fit.roll",
  "fit.tilt",
  "fit.twist",
  "fit.size",
  "fit.ringSize",
  "finger.flipToggle",
  "light.keyAngle",
  "light.keyHeight",
] as const;
export type PerRingTarget = (typeof PER_RING_TARGETS)[number];
export type StoredRingValue = number | string | boolean;

export type StoredRing = Readonly<{
  /** "r1", "r2" ... never reused in one doc. */
  id: string;
  marks: StoredMarks;
  values: Readonly<Partial<Record<PerRingTarget, StoredRingValue>>>;
}>;

export type RingsDoc = Readonly<{
  version: 1;
  photo: string;
  active: string;
  rings: readonly StoredRing[];
  /** Number of the next new id. Optional: old docs and the migrated doc derive it. */
  nextId?: number;
}>;

type Values = Readonly<Record<string, unknown>>;

export const RING_SELECT_GROUP = "ring-select";

function isValue(value: unknown): value is StoredRingValue {
  return (
    typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value))
  );
}

function pickRingValues(source: Values): Partial<Record<PerRingTarget, StoredRingValue>> {
  const out: Partial<Record<PerRingTarget, StoredRingValue>> = {};
  for (const target of PER_RING_TARGETS) {
    const value = source[target];
    if (isValue(value)) out[target] = value;
  }
  return out;
}

function readStoredRing(raw: unknown): StoredRing | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const entry = raw as { id?: unknown; marks?: unknown; values?: unknown };
  if (typeof entry.id !== "string" || entry.id === "") return null;
  const values =
    typeof entry.values === "object" && entry.values !== null && !Array.isArray(entry.values)
      ? pickRingValues(entry.values as Values)
      : {};
  return { id: entry.id, marks: normalizeStoredMarks(entry.marks), values };
}

function idNumber(id: string): number {
  const match = /^r(\d+)$/u.exec(id);
  return match ? Number(match[1]) : 0;
}

function nextIdOf(doc: RingsDoc): number {
  const highest = Math.max(0, ...doc.rings.map((ring) => idNumber(ring.id)));
  return Math.max(highest + 1, doc.nextId ?? 0);
}

/** The stored doc for this photo, or null when there is none (or it is for another photo). */
function readStoredDoc(values: Values, photoName: string): RingsDoc | null {
  const raw = values[RING_TARGETS.rings];
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const doc = raw as { version?: unknown; photo?: unknown; active?: unknown; rings?: unknown; nextId?: unknown };
  if (doc.version !== 1 || doc.photo !== photoName || !Array.isArray(doc.rings)) return null;
  const seen = new Set<string>();
  const rings: StoredRing[] = [];
  for (const item of doc.rings) {
    const ring = readStoredRing(item);
    if (!ring || seen.has(ring.id)) continue;
    seen.add(ring.id);
    rings.push(ring);
    if (rings.length >= MAX_RINGS) break;
  }
  if (rings.length === 0) return null;
  const active = typeof doc.active === "string" && seen.has(doc.active) ? doc.active : rings[0].id;
  const nextId = typeof doc.nextId === "number" && Number.isInteger(doc.nextId) && doc.nextId > 0 ? doc.nextId : undefined;
  return { active, nextId, photo: photoName, rings, version: 1 };
}

/** The ring list of this photo, with the flat values over the active entry. Old projects get one ring "r1". */
export function readRings(values: Values, photoName: string): RingsDoc {
  const flat: StoredRing = { id: "r1", marks: readStoredMarks(values, photoName), values: pickRingValues(values) };
  const stored = readStoredDoc(values, photoName);
  if (!stored) return { active: "r1", nextId: 2, photo: photoName, rings: [flat], version: 1 };
  const rings = stored.rings.map((ring) =>
    ring.id === stored.active ? { id: ring.id, marks: flat.marks, values: { ...ring.values, ...flat.values } } : ring,
  );
  const doc: RingsDoc = { ...stored, rings };
  return { ...doc, nextId: nextIdOf(doc) };
}

/** The values with the flat per-ring targets and the marks of the photo replaced by those of ring `id`. */
export function valuesForRing(values: Values, doc: RingsDoc, id: string): Values {
  const ring = doc.rings.find((item) => item.id === id);
  if (!ring) return values;
  if (id === doc.active) return values;
  // A target the stored ring lacks takes the new-ring value, as on select (flatPatch).
  return { ...values, ...flatPatch(values, doc.photo, ring) };
}

/** The flat targets (per-ring values and the marks store) that load `ring` into the editor. */
function flatPatch(values: Values, photoName: string, ring: StoredRing): Record<string, unknown> {
  // A target the stored ring lacks takes the new-ring value, so no value of the old ring stays behind.
  const fallback = newRingValues(values);
  const patch: Record<string, unknown> = {};
  for (const target of PER_RING_TARGETS) {
    const value = ring.values[target] ?? fallback[target];
    if (value !== undefined) patch[target] = value;
  }
  patch[RING_TARGETS.marks] = { ...readMarksStore(values), [photoName]: ring.marks };
  return patch;
}

function applyCommand(label: string, patch: Record<string, unknown>, group?: string): ToolcraftCommand {
  return {
    history: "record",
    ...(group ? { historyGroup: group } : {}),
    label,
    type: "controls.apply",
    values: patch,
  };
}

/** Makes ring `id` active: stores the flat values into the old active entry and loads ring `id`. */
export function selectRingCommand(values: Values, photoName: string, id: string): ToolcraftCommand | null {
  const doc = readRings(values, photoName);
  if (id === doc.active) return null;
  const ring = doc.rings.find((item) => item.id === id);
  if (!ring) return null;
  const next: RingsDoc = { ...doc, active: id };
  return applyCommand(
    "Select ring",
    { ...flatPatch(values, photoName, ring), [RING_TARGETS.rings]: next },
    RING_SELECT_GROUP,
  );
}

/** Values of a new ring: default fit, toggle not flipped, the current key light. */
export function newRingValues(values: Values): Partial<Record<PerRingTarget, StoredRingValue>> {
  const adjust = readAdjust({});
  const keyAngle = values[RING_TARGETS.keyAngle];
  const keyHeight = values[RING_TARGETS.keyHeight];
  return {
    "fit.across": adjust.acrossMm,
    "fit.along": adjust.alongMm,
    "fit.lift": adjust.liftMm,
    "fit.ringSize": String(adjust.ringSizeUs),
    "fit.roll": adjust.rollDeg,
    "fit.size": adjust.sizeFactor,
    "fit.station": adjust.station,
    "fit.tilt": adjust.tiltDeg,
    "fit.twist": adjust.twistDeg,
    "finger.flipToggle": false,
    "light.keyAngle": typeof keyAngle === "number" && Number.isFinite(keyAngle) ? keyAngle : LIGHT_DEFAULTS.keyAngleDeg,
    "light.keyHeight":
      typeof keyHeight === "number" && Number.isFinite(keyHeight) ? keyHeight : LIGHT_DEFAULTS.keyHeightDeg,
  };
}

/** Adds a ring (with these marks, or none) and makes it active. Null at MAX_RINGS. */
export function addRingCommand(
  values: Values,
  photoName: string,
  marks?: StoredMarks,
  overrides: Readonly<Partial<Record<PerRingTarget, StoredRingValue>>> = {},
): ToolcraftCommand | null {
  const doc = readRings(values, photoName);
  if (doc.rings.length >= MAX_RINGS) return null;
  const number = nextIdOf(doc);
  const ring: StoredRing = {
    id: `r${number}`,
    marks: marks ? normalizeStoredMarks(marks) : EMPTY_MARKS,
    values: { ...newRingValues(values), ...overrides },
  };
  const next: RingsDoc = { ...doc, active: ring.id, nextId: number + 1, rings: [...doc.rings, ring] };
  return applyCommand("Add ring", { ...flatPatch(values, photoName, ring), [RING_TARGETS.rings]: next });
}

export type PhotoSize = Readonly<{ width: number; height: number }>;

type CompleteMarks = StoredMarks & Readonly<{ base: Vec2; joint: Vec2; thumb: Vec2 }>;

function isComplete(marks: StoredMarks): marks is CompleteMarks {
  return marks.base !== null && marks.joint !== null && marks.thumb !== null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The shift clamped so that every mark stays inside the photo. A mark already outside never moves further out. */
function clampShift(points: readonly Vec2[], shift: Vec2, size: PhotoSize): Vec2 {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const clampAxis = (value: number, min: number, max: number, limit: number) =>
    Math.min(Math.max(value, Math.min(0, -min)), Math.max(0, limit - max));
  return [
    clampAxis(shift[0], Math.min(...xs), Math.max(...xs), size.width),
    clampAxis(shift[1], Math.min(...ys), Math.max(...ys), size.height),
  ];
}

function midpoint(marks: CompleteMarks): Vec2 {
  return [(marks.base[0] + marks.joint[0]) / 2, (marks.base[1] + marks.joint[1]) / 2];
}

/**
 * The marks of a copy: every mark moved by one shift, so the finger frame, the thumb side and the
 * edge distances stay the same. The shift is one finger width (edgeA + edgeB) across the finger axis,
 * first away from the thumb, then toward it, then two and three widths. It is clamped inside the photo.
 * The first shift that keeps at least half a width and does not land within half a width of another
 * ring wins; else the shift with the most room from the other rings.
 */
export function duplicateMarks(
  source: CompleteMarks,
  size: PhotoSize,
  others: readonly StoredMarks[] = [],
): CompleteMarks {
  const { base, joint, thumb } = source;
  const fallback = defaultEdgeDistance(base, joint);
  const width = (source.edgeA ?? fallback) + (source.edgeB ?? fallback);
  const dx = joint[0] - base[0];
  const dy = joint[1] - base[1];
  const length = Math.hypot(dx, dy) || 1;
  const normal: Vec2 = [-dy / length, dx / length];
  const thumbSide = (thumb[0] - base[0]) * normal[0] + (thumb[1] - base[1]) * normal[1];
  const away = thumbSide > 0 ? -1 : 1;
  const points = [base, joint, thumb];
  const centre = midpoint(source);
  const otherCentres = others.filter(isComplete).map(midpoint);
  let best: { shift: Vec2; room: number } | null = null;
  for (const factor of [1, 2, 3]) {
    for (const side of [away, -away]) {
      const wanted: Vec2 = [normal[0] * side * factor * width, normal[1] * side * factor * width];
      const shift = clampShift(points, wanted, size);
      const moved = Math.hypot(shift[0], shift[1]);
      const at: Vec2 = [centre[0] + shift[0], centre[1] + shift[1]];
      const room = Math.min(moved, ...otherCentres.map((c) => Math.hypot(c[0] - at[0], c[1] - at[1])));
      if (moved >= width / 2 && room >= width / 2) return moveMarks(source, shift);
      if (!best || room > best.room) best = { room, shift };
    }
  }
  return moveMarks(source, best?.shift ?? [0, 0]);
}

function moveMarks(marks: CompleteMarks, shift: Vec2): CompleteMarks {
  const move = (p: Vec2): Vec2 => [round2(p[0] + shift[0]), round2(p[1] + shift[1])];
  return { ...marks, base: move(marks.base), joint: move(marks.joint), thumb: move(marks.thumb) };
}

/**
 * Copies ring `id` (the active ring when no id is given): all per-ring values and its marks, moved
 * sideways (duplicateMarks). The copy becomes the active ring. Label "Duplicate ring", one undo step.
 * Null without a photo, at MAX_RINGS, for an unknown id, or when the ring has no complete marks.
 */
export function duplicateRingCommand(
  values: Values,
  photoName: string,
  size: PhotoSize | null,
  id?: string,
): ToolcraftCommand | null {
  if (!photoName || !size || !(size.width > 0) || !(size.height > 0)) return null;
  const doc = readRings(values, photoName);
  if (doc.rings.length >= MAX_RINGS) return null;
  const source = doc.rings.find((ring) => ring.id === (id ?? doc.active));
  if (!source || !isComplete(source.marks)) return null;
  const number = nextIdOf(doc);
  const others = doc.rings.filter((ring) => ring.id !== source.id).map((ring) => ring.marks);
  const copy: StoredRing = {
    id: `r${number}`,
    marks: duplicateMarks(source.marks, size, others),
    values: { ...newRingValues(values), ...source.values },
  };
  const next: RingsDoc = { ...doc, active: copy.id, nextId: number + 1, rings: [...doc.rings, copy] };
  return applyCommand("Duplicate ring", { ...flatPatch(values, photoName, copy), [RING_TARGETS.rings]: next });
}

/** Removes ring `id`. Null for the last ring or an unknown id. When the active ring goes, its neighbour becomes active. */
export function removeRingCommand(values: Values, photoName: string, id: string): ToolcraftCommand | null {
  const doc = readRings(values, photoName);
  if (doc.rings.length <= 1) return null;
  const index = doc.rings.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const rings = doc.rings.filter((item) => item.id !== id);
  const nextId = nextIdOf(doc);
  if (id !== doc.active) {
    return applyCommand("Remove ring", { [RING_TARGETS.rings]: { ...doc, nextId, rings } satisfies RingsDoc });
  }
  const neighbour = doc.rings[index + 1] ?? doc.rings[index - 1];
  const next: RingsDoc = { ...doc, active: neighbour.id, nextId, rings };
  return applyCommand("Remove ring", { ...flatPatch(values, photoName, neighbour), [RING_TARGETS.rings]: next });
}

/** The doc moved to a new photo name, with `map` applied to the marks of every ring. */
export function mapAllRingMarks(doc: RingsDoc, newPhoto: string, map: (marks: StoredMarks) => StoredMarks): RingsDoc {
  return { ...doc, photo: newPhoto, rings: doc.rings.map((ring) => ({ ...ring, marks: map(ring.marks) })) };
}

/** True when the doc holds more than the one migrated ring, so it must be stored. */
export function hasStoredRings(values: Values, photoName: string): boolean {
  return readStoredDoc(values, photoName) !== null;
}
