import {
  getToolcraftSceneElementRect,
  type ToolcraftImageAsset,
  type ToolcraftProductSceneBoundsProvider,
} from "@/toolcraft/runtime";

import {
  fingerImageFrame,
  solveRingPose,
  type CameraSpec,
  type FingerMarks,
  type RingAdjust,
  type RingPose,
  type Vec2,
} from "./pose";
import {
  LIGHT_DEFAULTS,
  MATCH_DEFAULTS,
  MATERIAL_DEFAULTS,
  SHADOW_DEFAULTS,
  type RingLight,
  type RingMaterial,
  type RingPhotoMatch,
} from "./ring-look";
import { DEFAULT_RING_SIZE_US, RING_SIZES_US } from "./ring-size";
import { readRings, valuesForRing } from "./ring-list";
import { RING_FINISHES, RING_TARGETS, type RingFinish } from "./ring-targets";
import { DEFAULT_SCREEN_LABEL } from "./screen-label";
import { SCREEN_DEFAULTS, readScreenFit, readScreenId, type RingScreen } from "./screen-ui";

/** Marks of one photo as stored in runtime state. Points are photo pixels. */
export type StoredMarks = Readonly<{
  base: Vec2 | null;
  joint: Vec2 | null;
  thumb: Vec2 | null;
  /** Finger edge distances from the marked axis at the station, photo px. */
  edgeA: number | null;
  edgeB: number | null;
}>;

export const EMPTY_MARKS: StoredMarks = {
  base: null,
  edgeA: null,
  edgeB: null,
  joint: null,
  thumb: null,
};

export type RingLook = Readonly<{
  finish: RingFinish;
  light: RingLight;
  match: RingPhotoMatch;
  material: RingMaterial;
  /** UI on the ring screen (live glass emission and final render composite). */
  screen: RingScreen;
  shadowReachPct: number;
  shadowStrength: number;
}>;

export type RingSceneState = Readonly<{
  adjust: RingAdjust;
  camera: CameraSpec;
  look: RingLook;
  marks: FingerMarks | null;
  photo: ToolcraftImageAsset;
  pose: RingPose | null;
  /** World rectangle of the photo. */
  rect: Readonly<{ x: number; y: number; width: number; height: number }>;
  stored: StoredMarks;
}>;

export type RingReadonlyState = Parameters<ToolcraftProductSceneBoundsProvider>[0]["state"];
type Values = Readonly<Record<string, unknown>>;

function num(values: Values, target: string, fallback: number): number {
  const value = values[target];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function point(value: unknown): Vec2 | null {
  return Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number" &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1])
    ? [value[0], value[1]]
    : null;
}

function distance(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function readPhotoAsset(state: Pick<RingReadonlyState, "mediaAssets">): ToolcraftImageAsset | null {
  for (const asset of state.mediaAssets) {
    if (
      asset.assetKind === "image" &&
      asset.lifecycle !== "unavailable" &&
      (asset.sourceTarget === undefined || asset.sourceTarget === RING_TARGETS.photo)
    ) {
      return asset as ToolcraftImageAsset;
    }
  }
  return null;
}

/** Marks are kept for each photo file name, so a photo keeps its marks. */
export function readMarksStore(values: Values): Readonly<Record<string, StoredMarks>> {
  const value = values[RING_TARGETS.marks];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, StoredMarks>)
    : {};
}

export function readStoredMarks(values: Values, photoName: string): StoredMarks {
  return normalizeStoredMarks(readMarksStore(values)[photoName]);
}

/** Marks from stored data; bad or missing parts become null. */
export function normalizeStoredMarks(value: unknown): StoredMarks {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return EMPTY_MARKS;
  const raw = value as Partial<StoredMarks>;
  return {
    base: point(raw.base),
    edgeA: distance(raw.edgeA),
    edgeB: distance(raw.edgeB),
    joint: point(raw.joint),
    thumb: point(raw.thumb),
  };
}

/** Default edge distance before the user drags the edge handles. */
export function defaultEdgeDistance(base: Vec2, joint: Vec2): number {
  return fingerImageFrame({ base, joint }).length * 0.24;
}

export function toFingerMarks(stored: StoredMarks, flipToggle: boolean): FingerMarks | null {
  if (!stored.base || !stored.joint || !stored.thumb) return null;
  const fallback = defaultEdgeDistance(stored.base, stored.joint);
  return {
    base: stored.base,
    edgeA: stored.edgeA ?? fallback,
    edgeB: stored.edgeB ?? fallback,
    flipToggle,
    joint: stored.joint,
    thumb: stored.thumb,
  };
}

function ringSize(value: unknown): number {
  const size = typeof value === "string" ? Number(value) : typeof value === "number" ? value : NaN;
  return (RING_SIZES_US as readonly number[]).includes(size) ? size : DEFAULT_RING_SIZE_US;
}

export function readAdjust(values: Values): RingAdjust {
  return {
    acrossMm: num(values, RING_TARGETS.across, 0),
    alongMm: num(values, RING_TARGETS.along, 0),
    liftMm: num(values, RING_TARGETS.lift, 0),
    rollDeg: num(values, RING_TARGETS.roll, 0),
    sizeFactor: Math.min(1.5, Math.max(0.4, num(values, RING_TARGETS.size, 0.85))),
    station: num(values, RING_TARGETS.station, 0.5),
    tiltDeg: num(values, RING_TARGETS.tilt, 0),
    twistDeg: num(values, RING_TARGETS.twist, 0),
    ringSizeUs: ringSize(values[RING_TARGETS.ringSize]),
  };
}

export function readLook(values: Values): RingLook {
  const finish = values[RING_TARGETS.finish];
  const T = RING_TARGETS;
  return {
    finish: RING_FINISHES.includes(finish as RingFinish) ? (finish as RingFinish) : "mercury",
    light: {
      ambient: num(values, T.ambient, LIGHT_DEFAULTS.ambient),
      keyAngleDeg: num(values, T.keyAngle, LIGHT_DEFAULTS.keyAngleDeg),
      keyHeightDeg: num(values, T.keyHeight, LIGHT_DEFAULTS.keyHeightDeg),
      keySoftness: num(values, T.keySoftness, LIGHT_DEFAULTS.keySoftness),
      keyStrength: num(values, T.keyStrength, LIGHT_DEFAULTS.keyStrength),
      keyWarmth: num(values, T.keyWarmth, LIGHT_DEFAULTS.keyWarmth),
      photoReflection: num(values, T.photoReflection, LIGHT_DEFAULTS.photoReflection),
      rimStrength: num(values, T.rimStrength, LIGHT_DEFAULTS.rimStrength),
      studioReflection: num(values, T.studioReflection, LIGHT_DEFAULTS.studioReflection),
      studioRotationDeg: num(values, T.studioRotation, LIGHT_DEFAULTS.studioRotationDeg),
    },
    match: {
      blackLevel: num(values, T.blackLevel, MATCH_DEFAULTS.blackLevel),
      edgeSoftness: num(values, T.edgeSoftness, MATCH_DEFAULTS.edgeSoftness),
      gain: num(values, T.gain, MATCH_DEFAULTS.gain),
      grain: num(values, T.grain, MATCH_DEFAULTS.grain),
    },
    material: {
      brightness: num(values, T.metalBrightness, MATERIAL_DEFAULTS.brightness),
      brushed: num(values, T.brushed, MATERIAL_DEFAULTS.brushed),
      glassReflection: num(values, T.glassReflection, MATERIAL_DEFAULTS.glassReflection),
      glassRoughness: num(values, T.glassRoughness, MATERIAL_DEFAULTS.glassRoughness),
      roughness: num(values, T.roughness, MATERIAL_DEFAULTS.roughness),
      tint: num(values, T.metalTint, MATERIAL_DEFAULTS.tint),
    },
    screen: {
      brightness: Math.min(2, Math.max(0, num(values, T.screenBrightness, SCREEN_DEFAULTS.brightness))),
      id: readScreenId(values[T.screenUi]),
      label: {
        fit: readScreenFit(values[T.screenFit]),
        offsetX: Math.min(1, Math.max(-1, num(values, T.screenOffsetX, DEFAULT_SCREEN_LABEL.offsetX))),
        offsetY: Math.min(1, Math.max(-1, num(values, T.screenOffsetY, DEFAULT_SCREEN_LABEL.offsetY))),
        rotationDeg: Math.min(180, Math.max(-180, num(values, T.screenRotation, DEFAULT_SCREEN_LABEL.rotationDeg))),
        scale: Math.min(3, Math.max(0.2, num(values, T.screenScale, DEFAULT_SCREEN_LABEL.scale))),
      },
    },
    shadowReachPct: num(values, T.shadowReach, SHADOW_DEFAULTS.reachPct),
    shadowStrength: num(values, T.shadowStrength, SHADOW_DEFAULTS.strength),
  };
}

/** Everything the canvas, the export and the pose file need, from one state. */
export function readRingScene(state: RingReadonlyState): RingSceneState | null {
  const photo = readPhotoAsset(state);
  return photo ? buildRingScene(photo, state.values) : null;
}

export function buildRingScene(photo: ToolcraftImageAsset, values: Values): RingSceneState {
  const camera: CameraSpec = {
    focalMmFf: Math.max(10, num(values, RING_TARGETS.focal, 50)),
    height: photo.sourceSize.height,
    width: photo.sourceSize.width,
  };
  const adjust = readAdjust(values);
  const stored = readStoredMarks(values, photo.fileName);
  const marks = toFingerMarks(stored, values[RING_TARGETS.flipToggle] === true);
  return {
    adjust,
    camera,
    look: readLook(values),
    marks,
    photo,
    pose: marks ? solveRingPose(marks, adjust, camera) : null,
    rect: getToolcraftSceneElementRect(photo),
    stored,
  };
}

/** One scene of a ring in the list, with its id and whether it is the active ring. */
export type RingSceneEntry = RingSceneState & { id: string; active: boolean };

/** One scene for each ring of the photo, the active ring included, in list order. */
export function buildRingScenes(photo: ToolcraftImageAsset, values: Values): readonly RingSceneEntry[] {
  const doc = readRings(values, photo.fileName);
  return doc.rings.map((ring) => ({
    ...buildRingScene(photo, ring.id === doc.active ? values : valuesForRing(values, doc, ring.id)),
    active: ring.id === doc.active,
    id: ring.id,
  }));
}
