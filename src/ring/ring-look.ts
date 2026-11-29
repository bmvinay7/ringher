/**
 * Light, material and photo match values of the ring, and the one mapping from
 * the panel values to physical quantities. The live three.js preview and the
 * Blender final render both read the result of `deriveLook`, so they cannot
 * disagree. This file has no runtime imports.
 */
import type { RingFinish } from "./ring-targets";

export type RingLight = Readonly<{
  /** Fill and sky level. 1 is the approved look. */
  ambient: number;
  /** Key direction in the image plane, degrees. 0 is the top of the image, 90 is the right. */
  keyAngleDeg: number;
  /** 0 is a grazing light from the side, 90 is a light at the camera. */
  keyHeightDeg: number;
  /** 0 is a small hard light, 1 is a large soft light. */
  keySoftness: number;
  keyStrength: number;
  /** -1 is cool, 0 is neutral, 1 is warm. */
  keyWarmth: number;
  /** Strength of the photo as the environment of the metal. */
  photoReflection: number;
  rimStrength: number;
  /** Strength of the studio HDRI. */
  studioReflection: number;
  studioRotationDeg: number;
}>;

export type RingMaterial = Readonly<{
  /** Multiplier of the finish base colour. */
  brightness: number;
  /** 0 is polished, 1 is a strong brushed grain around the band. */
  brushed: number;
  /** Blender "Specular IOR Level" of the black glass. */
  glassReflection: number;
  glassRoughness: number;
  roughness: number;
  /** -1 is cool, 1 is warm. */
  tint: number;
}>;

export type RingPhotoMatch = Readonly<{
  blackLevel: number;
  /** Gaussian sigma of the ring edge, photo px. */
  edgeSoftness: number;
  gain: number;
  /** Multiplier of the grain measured in the photo. */
  grain: number;
}>;

export const LIGHT_DEFAULTS: RingLight = {
  ambient: 1,
  keyAngleDeg: 6,
  keyHeightDeg: 14,
  keySoftness: 0.55,
  keyStrength: 1,
  keyWarmth: 0.35,
  photoReflection: 1,
  rimStrength: 0.75,
  studioReflection: 0.08,
  studioRotationDeg: 0,
};

export const MATERIAL_DEFAULTS: RingMaterial = {
  brightness: 1,
  brushed: 0,
  glassReflection: 0.035,
  glassRoughness: 0.03,
  roughness: 0.11,
  tint: 0,
};

export const MATCH_DEFAULTS: RingPhotoMatch = {
  blackLevel: 0.012,
  edgeSoftness: 0.5,
  gain: 1,
  grain: 1,
};

export const SHADOW_DEFAULTS = { reachPct: 16, strength: 0.6 } as const;

/** Linear base colour of the metal for each finish (the approved Blender values). */
export const FINISH_BASE: Readonly<Record<RingFinish, readonly [number, number, number]>> = {
  amber: [0.95, 0.66, 0.36],
  eclipse: [0.05, 0.05, 0.055],
  mercury: [0.93, 0.925, 0.915],
  slate: [0.36, 0.37, 0.39],
};

export type Rgb = readonly [number, number, number];
export type Vec3 = readonly [number, number, number];

export type AreaLight = Readonly<{
  color: Rgb;
  /** Unit vector from the ring to the light, camera space (+Y up, +Z to the camera). */
  dir: Vec3;
  distMm: number;
  radiance: number;
  /** Size at which `radiance` equals the strength value times 4 (or times 2 for the fill). */
  referenceSizeMm: number;
  sizeMm: number;
}>;

/** A soft edged emission disc that only the reflections see. */
export type ReflectionCard = Readonly<{
  color: Rgb;
  /** Unit vector from the ring to the card, camera space. */
  dir: Vec3;
  distMm: number;
  /** Radiance in the middle of the card, scene linear. */
  radiance: number;
  sizeMm: number;
  /** Share of the radius at which the soft edge starts. */
  soft: number;
}>;

/**
 * What the polished metal reflects. The metal has its own, darker environment:
 * a mirror shows every bright thing at full strength, so the lights that are
 * correct for skin turn a polished bezel white.
 */
export type ReflectionLook = Readonly<{
  /** Dim soft card behind the camera: the level of the faces that look at the camera. */
  fillCard: ReflectionCard;
  /** Strength of the photo projected on the finger proxy. */
  fingerProxy: number;
  /** Contrast of the reflected photo (gamma on linear values): darker shadows, same highlights. */
  gamma: number;
  /** Studio HDRI level for reflections. */
  hdriMetal: number;
  /**
   * Edge ring: a thin band of light all around the ring in the image plane, a little
   * toward the camera. The 45 degree chamfer of the bezel reflects the image plane, so it
   * shows one thin warm line all around, brightest on the key side.
   */
  edgeRing: EdgeRing;
  /** Small crisp card at the key direction: the thin bright lines on edges and curves. */
  keyCard: ReflectionCard;
  /** Strength of the sharp photo on the card behind the ring. */
  plateCard: number;
  /** Share of the mean photo colour in the fill card and in the studio: a warm photo gives warm metal. */
  plateTint: number;
  /** Photo as the environment, for reflections. */
  plateEnvMetal: number;
  rimCard: ReflectionCard;
  /** Sky gradient level for reflections. */
  skyMetal: number;
  /**
   * Key wash: one wide soft light at infinity on the key side, a little behind
   * the ring. It makes the side of the bezel and of the band that faces the key bright.
   */
  wash: Readonly<{
    color: Rgb;
    /** Hot core: a narrow bright strip inside the wide lobe. A curved band face shows one crisp line, not flat grey. */
    coreInnerDeg: number;
    coreOuterDeg: number;
    coreRadiance: number;
    dir: Vec3;
    innerDeg: number;
    outerDeg: number;
    radiance: number;
  }>;
}>;

export type EdgeRing = Readonly<{
  /** Level away from the key side, 0 to 1 of `radiance`. */
  base: number;
  color: Rgb;
  /** Elevation band toward the camera, degrees from the image plane. */
  highDeg: number;
  /** Key direction (only its image plane part is used). */
  keyDir: Vec3;
  /** Sharpness of the key side boost. */
  keyPower: number;
  lowDeg: number;
  radiance: number;
  softDeg: number;
}>;

/**
 * The black glass traces no reflections (the screen glass is a dome across its
 * width, so a sharp environment turns into lines along the finger). It shows
 * one analytic soft card on the key side.
 */
export type GlassSheen = Readonly<{
  /** Flat level under the card, scene linear. */
  ambient: number;
  color: Rgb;
  /** Unit vector from the ring to the card, camera space. */
  dir: Vec3;
  /** Level of the soft gradient from the glass edge nearest to the card, 0 to 1 of `strength`. */
  edge: number;
  /** Start of that gradient: 0 is the screen centre, 1 is the edge. */
  edgeStart: number;
  innerDeg: number;
  /** Level of the card on the reflection vector, 0 to 1 of `strength`. It falls for a key near the camera. */
  lobe: number;
  outerDeg: number;
  /** Radiance of the card times the 4 % reflection of glass, scene linear. */
  strength: number;
}>;

export type DerivedLook = Readonly<{
  comp: Readonly<{
    blackLevel: Rgb;
    edgeBlurPx: number;
    gain: number;
    grain: number;
    /** Contact shadow reach as a fraction of the finger width. */
    shadowReachOfFinger: number;
    shadowStrength: number;
    /** Highlight roll-off, scene linear: [start, white]. */
    shoulder: readonly [number, number];
    /** "max": the steel rolls off on its brightest channel with RGB scaled together, so warm lines stay warm. */
    shoulderMode: "channel" | "max";
  }>;
  fill: AreaLight;
  glassRough: number;
  glassSheen: GlassSheen;
  glassSpec: number;
  hdriMix: number;
  hdriRotDeg: number;
  key: AreaLight;
  plateEnv: number;
  reflection: ReflectionLook;
  rim: AreaLight;
  skyStrength: number;
  steelAniso: number;
  steelBase: Rgb;
  steelBrush: number;
  steelRough: number;
  /** "around": the anisotropy tangent turns around the ring axis, the highlights run along the band. */
  steelTangent: "around" | "axis";
}>;

const clamp = (value: number, low: number, high: number): number =>
  Math.min(high, Math.max(low, value));

/** Light colour for a warmth value. 0.35 gives the approved warm key (1, 0.9, 0.8). */
export function warmthRgb(warmth: number): Rgb {
  const w = clamp(warmth, -1, 1);
  return w >= 0 ? [1, 1 - 0.286 * w, 1 - 0.571 * w] : [1 + 0.45 * w, 1 + 0.18 * w, 1];
}

/**
 * Direction from the ring to a light. `angleDeg` turns in the image plane,
 * clockwise from the top of the image. `heightDeg` lifts the light from the
 * image plane toward the camera.
 */
export function lightDirection(angleDeg: number, heightDeg: number): Vec3 {
  const a = (angleDeg * Math.PI) / 180;
  const h = (clamp(heightDeg, 0, 90) * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)];
}

/** Inverse of `lightDirection` for an image direction (x right, y down). */
export function angleFromImageVector(x: number, y: number): number {
  const angle = (Math.atan2(x, -y) * 180) / Math.PI;
  return (angle + 360) % 360;
}

const KEY_REFERENCE_SIZE_MM = 302;
/** Roughness of the fully brushed steel. Anisotropy shows only on a rough surface. */
const BRUSHED_ROUGHNESS = 0.38;
/** Size of the crisp key card as a share of the key area light. */
const KEY_CARD_SHARE = 0.56;
/** The key wash sits this far behind the image plane, degrees. */
const WASH_ELEVATION_DEG = -15;
/** The reflected highlights (key card, edge ring) are this much warmer than the key light. */
const HIGHLIGHT_EXTRA_WARMTH = 0.25;

export function deriveLook(
  finish: RingFinish,
  light: RingLight,
  material: RingMaterial,
  match: RingPhotoMatch,
  shadow: Readonly<{ reachPct: number; strength: number }>,
): DerivedLook {
  // Softness changes the size only. The radiance falls with the area, so the
  // light on the ring stays the same.
  const keySize = 60 + 440 * clamp(light.keySoftness, 0, 1);
  const areaRatio = (KEY_REFERENCE_SIZE_MM / keySize) ** 2;
  const base = FINISH_BASE[finish] ?? FINISH_BASE.mercury;
  const tint = clamp(material.tint, -1, 1);
  const tintRgb: Rgb = tint >= 0 ? [1, 1 - 0.1 * tint, 1 - 0.25 * tint] : [1 + 0.2 * tint, 1 + 0.07 * tint, 1];
  const brushed = clamp(material.brushed, 0, 1);
  const black = Math.max(0, match.blackLevel);
  const keyDir = lightDirection(light.keyAngleDeg, light.keyHeightDeg);
  const keyColor = warmthRgb(light.keyWarmth);
  // Warm highlight colour of polished steel in the approved images: 0.35 gives (1, 0.83, 0.66).
  const highlightColor = warmthRgb(light.keyWarmth + HIGHLIGHT_EXTRA_WARMTH);
  const keyStrength = Math.max(0, light.keyStrength);
  const ambient = Math.max(0, light.ambient);
  const photo = Math.max(0, light.photoReflection);
  // Share of the key direction that lies in the image plane. A key at the
  // camera has no side, so it gives no wash and no glass edge gradient.
  const inPlane = Math.hypot(keyDir[0], keyDir[1]);
  const washElevation = (WASH_ELEVATION_DEG * Math.PI) / 180;
  const washDir: Vec3 =
    inPlane > 1e-4
      ? [
          (keyDir[0] / inPlane) * Math.cos(washElevation),
          (keyDir[1] / inPlane) * Math.cos(washElevation),
          Math.sin(washElevation),
        ]
      : [0, 0, 1];
  const roughness = clamp(material.roughness, 0.02, 1);
  const side = Math.min(1, inPlane / 0.5);
  // A key near the camera is in the mirror of every face that looks at the camera: the flat bezel
  // and the flat glass. That gives a white bezel and grey glass. The crisp card fades inside
  // 30 degrees from the camera axis, the glass card inside 60 degrees.
  const fromCameraDeg = 90 - clamp(light.keyHeightDeg, 0, 90);
  const keyCardFade = Math.max(0.05, smoothstep(12, 30, fromCameraDeg));
  const glassLobe = smoothstep(35, 60, fromCameraDeg);
  return {
    comp: {
      // The approved black level is slightly warm: (0.012, 0.008, 0.007).
      blackLevel: [black, black * 0.667, black * 0.583],
      edgeBlurPx: Math.max(0, match.edgeSoftness),
      gain: Math.max(0, match.gain),
      grain: Math.max(0, match.grain),
      // Panel defaults (0.6 and 16 %) give the approved 0.7 and 0.22.
      shadowReachOfFinger: (0.22 * Math.max(0, shadow.reachPct)) / SHADOW_DEFAULTS.reachPct,
      shadowStrength: clamp((0.7 * shadow.strength) / SHADOW_DEFAULTS.strength, 0, 1.2),
      shoulder: [0.5, 0.95],
      // A roll-off on each channel pushed warm lines to grey. The screen glass keeps the per channel roll-off.
      shoulderMode: "max",
    },
    fill: {
      color: [1, 0.86, 0.72],
      dir: normalise([-0.15, 0.35, 1]),
      distMm: 400,
      radiance: 2 * Math.max(0, light.ambient),
      referenceSizeMm: 200,
      sizeMm: 200,
    },
    glassRough: clamp(material.glassRoughness, 0, 1),
    glassSheen: {
      ambient: 0.0006,
      color: keyColor,
      dir: keyDir,
      edge: 0.28 * side,
      edgeStart: 0.45,
      innerDeg: 8,
      lobe: glassLobe,
      // Glass roughness widens the soft card. 0.03 gives 40 degrees.
      outerDeg: clamp(34 + 200 * clamp(material.glassRoughness, 0, 1), 20, 85),
      // Glass reflection 0.035 with key strength 1 gives 0.05.
      strength: (0.05 / 0.035) * clamp(material.glassReflection, 0, 1) * keyStrength,
    },
    glassSpec: clamp(material.glassReflection, 0, 1),
    hdriMix: Math.max(0, light.studioReflection),
    hdriRotDeg: light.studioRotationDeg,
    key: {
      color: keyColor,
      dir: keyDir,
      distMm: 400,
      radiance: 4 * keyStrength * areaRatio,
      referenceSizeMm: KEY_REFERENCE_SIZE_MM,
      sizeMm: keySize,
    },
    plateEnv: photo,
    reflection: {
      fillCard: {
        color: [1, 1, 1],
        dir: normalise([0, 0.1, 1]),
        distMm: 400,
        // Low: the flat faces that look at the camera stay dark, so the edge lines read crisp.
        radiance: 0.15 * ambient,
        sizeMm: 320,
        soft: 0.2,
      },
      fingerProxy: 0.6 * photo,
      gamma: 2.2,
      edgeRing: {
        base: 0.6,
        color: highlightColor,
        highDeg: 12,
        keyDir,
        keyPower: 2,
        lowDeg: -4,
        // Rough brushed steel averages the whole ring into a pale grey: the ring fades out with the grain.
        radiance: 2.4 * keyStrength * (1 - brushed),
        softDeg: 4,
      },
      // Studio reflection 0.08 gives 0.1: the neutral studio greyed the flat bezel and cooled its lines.
      hdriMetal: 1.25 * Math.max(0, light.studioReflection),
      keyCard: {
        color: highlightColor,
        dir: keyDir,
        distMm: 400,
        radiance: 12 * keyStrength * keyCardFade,
        sizeMm: KEY_CARD_SHARE * keySize,
        soft: 0.5,
      },
      plateCard: 0.6 * photo,
      plateEnvMetal: 0.4 * photo,
      plateTint: 0.6,
      rimCard: {
        color: [1, 1, 1],
        dir: lightDirection(light.keyAngleDeg + 180, 20),
        distMm: 300,
        radiance: 4 * Math.max(0, light.rimStrength),
        sizeMm: 80,
        soft: 0.5,
      },
      skyMetal: 0.35 * ambient,
      wash: {
        color: keyColor,
        coreInnerDeg: 3,
        // Softness widens the core. 0.55 gives 14 degrees.
        coreOuterDeg: 8 + 11 * clamp(light.keySoftness, 0, 1),
        coreRadiance: 0.85 * keyStrength * side,
        dir: washDir,
        innerDeg: 5,
        // Softness widens the wash. 0.55 gives 55 degrees.
        outerDeg: 38.5 + 30 * clamp(light.keySoftness, 0, 1),
        radiance: 0.2 * keyStrength * side,
      },
    },
    // Opposite the key in the image plane, a little toward the camera.
    rim: {
      color: [1, 1, 1],
      dir: lightDirection(light.keyAngleDeg + 180, 20),
      distMm: 300,
      radiance: 4 * Math.max(0, light.rimStrength),
      referenceSizeMm: 180,
      sizeMm: 180,
    },
    skyStrength: ambient,
    steelAniso: 0.85 * brushed,
    steelBase: [
      clamp(base[0] * material.brightness * tintRgb[0], 0, 1),
      clamp(base[1] * material.brightness * tintRgb[1], 0, 1),
      clamp(base[2] * material.brightness * tintRgb[2], 0, 1),
    ],
    // The grain lines are smaller than a photo pixel. A low bump keeps a hint of texture without noise.
    steelBrush: 0.3 * brushed,
    // Brushed steel is rough: anisotropy on a mirror surface changes nothing.
    steelRough: roughness + (Math.max(roughness, BRUSHED_ROUGHNESS) - roughness) * brushed,
    steelTangent: "around",
  };
}

function smoothstep(low: number, high: number, value: number): number {
  const t = clamp((value - low) / (high - low), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalise(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** The `look` object of the pose file. The backend maps `derived` onto the Blender params. */
export function buildLookDocument(
  finish: RingFinish,
  light: RingLight,
  material: RingMaterial,
  match: RingPhotoMatch,
  shadow: Readonly<{ reachPct: number; strength: number }>,
  fingerWidthPx: number,
) {
  const d = deriveLook(finish, light, material, match, shadow);
  const area = (a: AreaLight) => ({
    color: [...a.color],
    dir: [...a.dir],
    dist: a.distMm,
    radiance: a.radiance,
    size: a.sizeMm,
  });
  const card = (c: ReflectionCard) => ({
    color: [...c.color],
    dir: [...c.dir],
    dist: c.distMm,
    radiance: c.radiance,
    size: c.sizeMm,
    soft: c.soft,
  });
  return {
    version: 3,
    light: {
      key_angle_deg: light.keyAngleDeg,
      key_height_deg: light.keyHeightDeg,
      key_strength: light.keyStrength,
      key_warmth: light.keyWarmth,
      key_softness: light.keySoftness,
      rim_strength: light.rimStrength,
      photo_reflection: light.photoReflection,
      studio_reflection: light.studioReflection,
      studio_rotation_deg: light.studioRotationDeg,
      ambient: light.ambient,
    },
    material: {
      finish,
      roughness: material.roughness,
      brushed: material.brushed,
      brightness: material.brightness,
      tint: material.tint,
      glass_reflection: material.glassReflection,
      glass_roughness: material.glassRoughness,
    },
    photo_match: {
      shadow_strength: shadow.strength,
      shadow_reach_pct: shadow.reachPct,
      gain: match.gain,
      black_level: match.blackLevel,
      grain: match.grain,
      edge_softness: match.edgeSoftness,
    },
    /** Blender render params from the values above. Camera space, mm. */
    derived: {
      note: "dir is a unit vector from the ring to the light: +X image right, +Y image top, +Z to the camera",
      key: area(d.key),
      rim: { ...area(d.rim), diffuse: false },
      fill: area(d.fill),
      steel_base: [...d.steelBase],
      steel_rough: d.steelRough,
      steel_aniso: d.steelAniso,
      steel_brush: d.steelBrush,
      steel_tangent: d.steelTangent,
      glass_spec: d.glassSpec,
      glass_rough: d.glassRough,
      plate_env: d.plateEnv,
      hdri_mix: d.hdriMix,
      hdri_rot: [90, 0, d.hdriRotDeg],
      sky_strength: d.skyStrength,
      // Reflections of the metal (version 2). The area lights above give the diffuse light and the shadow.
      refl: {
        plate_env: d.reflection.plateEnvMetal,
        sky: d.reflection.skyMetal,
        hdri: d.reflection.hdriMetal,
        gamma: d.reflection.gamma,
        plate_card: d.reflection.plateCard,
        plate_tint: d.reflection.plateTint,
        finger_proxy: d.reflection.fingerProxy,
        key_card: card(d.reflection.keyCard),
        rim_card: card(d.reflection.rimCard),
        fill_card: { ...card(d.reflection.fillCard), plate_tint: true },
        wash: {
          color: [...d.reflection.wash.color],
          dir: [...d.reflection.wash.dir],
          inner_deg: d.reflection.wash.innerDeg,
          outer_deg: d.reflection.wash.outerDeg,
          radiance: d.reflection.wash.radiance,
          core_radiance: d.reflection.wash.coreRadiance,
          core_inner_deg: d.reflection.wash.coreInnerDeg,
          core_outer_deg: d.reflection.wash.coreOuterDeg,
        },
        ring: {
          base: d.reflection.edgeRing.base,
          color: [...d.reflection.edgeRing.color],
          high_deg: d.reflection.edgeRing.highDeg,
          key_dir: [...d.reflection.edgeRing.keyDir],
          key_power: d.reflection.edgeRing.keyPower,
          low_deg: d.reflection.edgeRing.lowDeg,
          radiance: d.reflection.edgeRing.radiance,
          soft_deg: d.reflection.edgeRing.softDeg,
        },
      },
      glass_sheen: {
        ambient: [d.glassSheen.ambient, d.glassSheen.ambient, d.glassSheen.ambient],
        color: [...d.glassSheen.color],
        dir: [...d.glassSheen.dir],
        edge: d.glassSheen.edge,
        edge_start: d.glassSheen.edgeStart,
        inner_deg: d.glassSheen.innerDeg,
        lobe: d.glassSheen.lobe,
        outer_deg: d.glassSheen.outerDeg,
        strength: d.glassSheen.strength,
      },
      comp: {
        gain: d.comp.gain,
        black_level: [...d.comp.blackLevel],
        grain: d.comp.grain,
        edge_blur: d.comp.edgeBlurPx,
        shadow_strength: d.comp.shadowStrength,
        shadow_reach_px: Math.max(2, Math.round(fingerWidthPx * d.comp.shadowReachOfFinger)),
        shoulder: [...d.comp.shoulder],
        shoulder_mode: d.comp.shoulderMode,
      },
    },
  };
}
