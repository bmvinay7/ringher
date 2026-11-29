/** Runtime value targets and action ids shared by the schema, canvas and export. */
export const RING_TARGETS = {
  across: "fit.across",
  aiPass: "final.aiPass",
  finalResults: "final.results",
  showFinal: "final.show",
  along: "fit.along",
  finish: "look.finish",
  flipToggle: "finger.flipToggle",
  focal: "source.focalLength",
  lift: "fit.lift",
  marks: "finger.marks",
  photo: "source.photo",
  /** The ring list of the photo (src/ring/ring-list.ts). The flat values are the active ring. */
  rings: "rings.doc",
  ringSize: "fit.ringSize",
  roll: "fit.roll",
  shadowReach: "look.shadowReach",
  shadowStrength: "look.shadowStrength",
  showMarks: "finger.showMarks",
  size: "fit.size",
  station: "fit.station",
  tilt: "fit.tilt",
  twist: "fit.twist",
  // Light
  keyAngle: "light.keyAngle",
  keyHeight: "light.keyHeight",
  keyStrength: "light.keyStrength",
  keyWarmth: "light.keyWarmth",
  keySoftness: "light.keySoftness",
  rimStrength: "light.rimStrength",
  photoReflection: "light.photoReflection",
  studioReflection: "light.studioReflection",
  studioRotation: "light.studioRotation",
  ambient: "light.ambient",
  // Material
  roughness: "material.roughness",
  brushed: "material.brushed",
  metalBrightness: "material.brightness",
  metalTint: "material.tint",
  glassReflection: "material.glassReflection",
  glassRoughness: "material.glassRoughness",
  // Photo match
  gain: "match.gain",
  blackLevel: "match.blackLevel",
  grain: "match.grain",
  edgeSoftness: "match.edgeSoftness",
  // Screen
  screenUi: "screen.ui",
  screenBrightness: "screen.brightness",
  screenOffsetX: "screen.offsetX",
  screenOffsetY: "screen.offsetY",
  screenScale: "screen.scale",
  screenRotation: "screen.rotation",
  screenFit: "screen.fit",
} as const;

export const RING_ACTIONS = {
  allProjects: "source.allProjects",
  clearMarks: "finger.clearMarks",
  rotate180: "fit.rotate180",
  autoLight: "light.autoFromPhoto",
  finalRender: "final.render",
  renderFinishes: "final.renderFinishes",
  finalSave: "final.save",
  finalOpen: "final.open",
  exportNative: "export.pngNative",
  exportDouble: "export.png2x",
  exportPose: "export.poseJson",
} as const;

export const RING_FINISHES = ["mercury", "eclipse", "amber", "slate"] as const;
export type RingFinish = (typeof RING_FINISHES)[number];
