/**
 * Ring screen UI (live preview and Blender final render). A screen is a
 * built-in image (public/ring/ui and pipeline/assets/ui, drawn by
 * pipeline/assets/ui/bake_ui.py on the screen canvas) or a library screen of
 * the user ("custom:<id>"). The image is a label
 * on the glass: placed on the screen canvas with the formulas of screen-label.ts,
 * then moved, scaled and turned. Image right is ring +X, image top is ring +Y
 * (away from the side marker): not mirrored, and upright for the wearer.
 */
import { DEFAULT_SCREEN_LABEL, SCREEN_CANVAS_MM, type ScreenFit, type ScreenLabelTransform } from "./screen-label";

export const SCREEN_OFF = "off";
export const SCREEN_CUSTOM_PREFIX = "custom:";
const CUSTOM_ID = /^[a-z0-9-]{6,64}$/u;

export const SCREEN_UIS = [
  { file: "sample-clock.png", id: "sample-clock", label: "Sample clock" },
] as const;

export type ScreenUiId = (typeof SCREEN_UIS)[number]["id"];
export type ScreenId = ScreenUiId | typeof SCREEN_OFF | `custom:${string}`;

/** Canvas of the baked built-in images: the screen top glass, ring-local mm. */
export const SCREEN_UI_CANVAS_MM = SCREEN_CANVAS_MM;
/** Linear emission of UI white at brightness 1 (the pilot composite value). */
export const SCREEN_UI_WHITE_LINEAR = 0.8;
export const SCREEN_BRIGHTNESS_DEFAULT = 1;

export type RingScreen = Readonly<{
  /** "off", a built-in id or "custom:<library id>". */
  id: ScreenId;
  /** 0 is dark, 1 is the default level, 2 is twice as bright. */
  brightness: number;
  label: ScreenLabelTransform;
}>;

export const SCREEN_DEFAULTS: RingScreen = {
  brightness: SCREEN_BRIGHTNESS_DEFAULT,
  id: SCREEN_OFF,
  label: DEFAULT_SCREEN_LABEL,
};

/** The library id of a "custom:<id>" value, or null. */
export function customScreenId(id: unknown): string | null {
  if (typeof id !== "string" || !id.startsWith(SCREEN_CUSTOM_PREFIX)) return null;
  const rest = id.slice(SCREEN_CUSTOM_PREFIX.length);
  return CUSTOM_ID.test(rest) ? rest : null;
}

export function readScreenId(value: unknown): ScreenId {
  if (SCREEN_UIS.some((screen) => screen.id === value)) return value as ScreenUiId;
  const custom = customScreenId(value);
  return custom ? `custom:${custom}` : SCREEN_OFF;
}

export function readScreenFit(value: unknown): ScreenFit {
  return value === "fit" ? "fit" : "fill";
}

/** File of a built-in UI image, or null for "off" and library screens. */
export function screenUiFile(id: ScreenId): string | null {
  return SCREEN_UIS.find((screen) => screen.id === id)?.file ?? null;
}

/** Value written to the pose file (pose.ring_fitter.screen) for the final render. */
export function screenPoseDocument(screen: RingScreen) {
  const { label } = screen;
  return {
    brightness: screen.brightness,
    id: screen.id,
    label: {
      fit: label.fit,
      offset_x: label.offsetX,
      offset_y: label.offsetY,
      rotation_deg: label.rotationDeg,
      scale: label.scale,
    },
  };
}
