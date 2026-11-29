import {
  defineToolcraft,
  defineToolcraftCustomControlType,
  imageExportModule,
  mediaSourceModule,
  type ToolcraftControlSectionSchema,
} from "@/toolcraft/runtime";

import {
  LIGHT_DEFAULTS,
  MATCH_DEFAULTS,
  MATERIAL_DEFAULTS,
  SHADOW_DEFAULTS,
} from "../ring/ring-look";
import { RING_SIZES_US } from "../ring/ring-size";
import { RING_ACTIONS, RING_TARGETS } from "../ring/ring-targets";
import { SCREEN_BRIGHTNESS_DEFAULT, SCREEN_OFF } from "../ring/screen-ui";
import appDefaults from "./app-defaults.json" with { type: "json" };
import { appIdentity } from "./app-identity";

const always = { mode: "always" } as const;

const sourceSection = {
  controls: {
    photo: {
      applicability: always,
      assetKind: "image",
      defaultValue: null,
      label: "Hand photo",
      target: RING_TARGETS.photo,
      type: "fileDrop",
    },
    focal: {
      applicability: always,
      defaultValue: 50,
      description:
        "Full-frame equivalent focal length of the pinhole camera. 50 mm is a normal lens.",
      label: "Lens",
      max: 135,
      min: 24,
      performanceReason: "Changes the camera of one small ring render.",
      performanceRole: "responsiveness",
      sliderValueKind: "continuous",
      step: 1,
      target: RING_TARGETS.focal,
      type: "slider",
      unit: "mm",
    },
    projects: {
      actions: [
        {
          label: "All projects",
          value: RING_ACTIONS.allProjects,
          variant: "outline",
        },
      ],
      applicability: always,
      label: false,
      target: "source.actions",
      type: "actions",
    },
  },
  id: "source",
  title: "Photo",
} as const satisfies ToolcraftControlSectionSchema;

const fingerSection = {
  controls: {
    showMarks: {
      applicability: always,
      defaultValue: true,
      description: "Shows the finger marks on the photo. Marks never appear in exports.",
      label: "Show marks",
      target: RING_TARGETS.showMarks,
      type: "switch",
    },
    flipToggle: {
      applicability: always,
      defaultValue: false,
      description:
        "The toggle faces the thumb mark. Switch this on only to put the toggle on the other side.",
      label: "Flip toggle side",
      target: RING_TARGETS.flipToggle,
      type: "switch",
    },
    clearMarks: {
      actions: [
        {
          icon: "eraser",
          label: "Clear marks",
          value: RING_ACTIONS.clearMarks,
          variant: "outline",
        },
      ],
      applicability: always,
      label: false,
      target: "finger.actions",
      type: "actions",
    },
  },
  description:
    "Click the base knuckle, then the first joint, then the thumb side on the photo. Drag the marks and the two edge handles to refine.",
  id: "finger",
  title: "Finger",
} as const satisfies ToolcraftControlSectionSchema;

function fitSlider(
  target: string,
  label: string,
  description: string,
  min: number,
  max: number,
  step: number,
  defaultValue: number,
  unit?: string,
) {
  return {
    applicability: always,
    defaultValue,
    description,
    label,
    max,
    min,
    performanceReason: "Changes the pose of one small ring render.",
    performanceRole: "responsiveness",
    sliderValueKind: "continuous",
    step,
    target,
    type: "slider",
    ...(unit ? { unit } : {}),
  } as const;
}

const fitSection = {
  controls: {
    ringSize: {
      applicability: always,
      defaultValue: "9",
      description:
        "US ring size of the real ring. A bigger size makes the band bigger; the screen module stays the same size, so it looks smaller on a bigger finger.",
      label: "Ring size",
      options: RING_SIZES_US.map((size) => ({ label: `US ${size}`, value: String(size) })),
      performanceReason: "Changes the band shape of one small ring render.",
      performanceRole: "responsiveness",
      target: RING_TARGETS.ringSize,
      type: "select",
    },
    size: fitSlider(
      RING_TARGETS.size,
      "Size",
      "Ring inner diameter divided by the finger width.",
      0.7,
      1.1,
      0.005,
      0.85,
    ),
    station: fitSlider(
      RING_TARGETS.station,
      "Station",
      "Position on the segment. 0 is the base knuckle, 1 is the first joint.",
      0,
      1,
      0.01,
      0.5,
    ),
    along: fitSlider(
      RING_TARGETS.along,
      "Along finger",
      "Moves the ring along the finger, toward the fingertip.",
      -15,
      15,
      0.1,
      0,
      "mm",
    ),
    across: fitSlider(
      RING_TARGETS.across,
      "Across finger",
      "Moves the ring across the finger, toward the thumb.",
      -8,
      8,
      0.1,
      0,
      "mm",
    ),
    lift: fitSlider(
      RING_TARGETS.lift,
      "Lift",
      "Moves the ring off the finger, toward the camera.",
      -6,
      10,
      0.1,
      0,
      "mm",
    ),
    roll: fitSlider(
      RING_TARGETS.roll,
      "Roll",
      "Turns the ring about the finger axis. Positive turns the screen toward the toggle side.",
      -180,
      180,
      0.5,
      0,
      "°",
    ),
    tilt: fitSlider(
      RING_TARGETS.tilt,
      "Tilt",
      "Turns the ring about the across-finger axis. Positive brings the fingertip end toward the camera.",
      -180,
      180,
      0.5,
      0,
      "°",
    ),
    twist: fitSlider(
      RING_TARGETS.twist,
      "Twist",
      "Turns the ring about the screen normal. Drag the round handle on the canvas to turn it.",
      -180,
      180,
      0.5,
      0,
      "°",
    ),
    rotate: {
      actions: [
        {
          icon: "rotate-ccw",
          label: "Rotate 180°",
          value: RING_ACTIONS.rotate180,
          variant: "outline",
        },
      ],
      applicability: always,
      label: false,
      target: "fit.actions",
      type: "actions",
    },
  },
  id: "fit",
  title: "Fit",
} as const satisfies ToolcraftControlSectionSchema;

function lookSlider(
  target: string,
  label: string,
  description: string,
  min: number,
  max: number,
  step: number,
  defaultValue: number,
  reason: string,
  unit?: string,
) {
  return {
    applicability: always,
    defaultValue,
    description,
    label,
    max,
    min,
    performanceReason: reason,
    performanceRole: "responsiveness",
    sliderValueKind: "continuous",
    step,
    target,
    type: "slider",
    ...(unit ? { unit } : {}),
  } as const;
}

const LIGHT_REASON = "Rebuilds one small environment map and one small ring render.";
const MATERIAL_REASON = "Changes one material of one small ring render.";
const MATCH_REASON = "Changes one 2D pass of the small ring layer.";

const lightSection = {
  controls: {
    keyAngle: lookSlider(
      RING_TARGETS.keyAngle,
      "Key angle",
      "Side of the main light in the image. 0 is the top of the image, 90 is the right, 180 is the bottom, 270 is the left.",
      0,
      360,
      1,
      LIGHT_DEFAULTS.keyAngleDeg,
      LIGHT_REASON,
      "°",
    ),
    keyHeight: lookSlider(
      RING_TARGETS.keyHeight,
      "Key height",
      "0 is a grazing light from the side of the image. 90 is a light at the camera.",
      0,
      90,
      1,
      LIGHT_DEFAULTS.keyHeightDeg,
      LIGHT_REASON,
      "°",
    ),
    keyStrength: lookSlider(
      RING_TARGETS.keyStrength,
      "Key strength",
      "Brightness of the main light. 1 is the approved look.",
      0,
      4,
      0.01,
      LIGHT_DEFAULTS.keyStrength,
      LIGHT_REASON,
    ),
    keyWarmth: lookSlider(
      RING_TARGETS.keyWarmth,
      "Key warmth",
      "Colour of the main light. -1 is cool blue, 0 is neutral, 1 is warm orange.",
      -1,
      1,
      0.01,
      LIGHT_DEFAULTS.keyWarmth,
      LIGHT_REASON,
    ),
    keySoftness: lookSlider(
      RING_TARGETS.keySoftness,
      "Key softness",
      "Size of the main light. 0 is a small hard light, 1 is a large soft light. The light on the ring stays the same.",
      0,
      1,
      0.01,
      LIGHT_DEFAULTS.keySoftness,
      LIGHT_REASON,
    ),
    rimStrength: lookSlider(
      RING_TARGETS.rimStrength,
      "Rim strength",
      "A second light opposite the key. It lights the ring only and makes no shadow.",
      0,
      4,
      0.01,
      LIGHT_DEFAULTS.rimStrength,
      LIGHT_REASON,
    ),
    photoReflection: lookSlider(
      RING_TARGETS.photoReflection,
      "Photo reflection",
      "How strongly the metal reflects the photo.",
      0,
      3,
      0.01,
      LIGHT_DEFAULTS.photoReflection,
      LIGHT_REASON,
    ),
    studioReflection: lookSlider(
      RING_TARGETS.studioReflection,
      "Studio reflection",
      "How strongly the metal reflects a studio (HDRI) around the photo.",
      0,
      1,
      0.01,
      LIGHT_DEFAULTS.studioReflection,
      LIGHT_REASON,
    ),
    studioRotation: lookSlider(
      RING_TARGETS.studioRotation,
      "Studio rotation",
      "Turns the studio about the vertical axis of the image.",
      0,
      360,
      1,
      LIGHT_DEFAULTS.studioRotationDeg,
      LIGHT_REASON,
      "°",
    ),
    ambient: lookSlider(
      RING_TARGETS.ambient,
      "Ambient",
      "Level of the soft fill light from the camera side and of the sky.",
      0,
      3,
      0.01,
      LIGHT_DEFAULTS.ambient,
      LIGHT_REASON,
    ),
    autoLight: {
      actions: [
        {
          icon: "wand-sparkles",
          label: "Auto from photo (estimate)",
          value: RING_ACTIONS.autoLight,
          variant: "outline",
        },
      ],
      applicability: always,
      label: false,
      target: "light.actions",
      type: "actions",
    },
  },
  description:
    "The same light values drive the live preview and the final render. Auto estimates the key angle, the key height and the key warmth from the skin near the ring.",
  id: "light",
  title: "Light",
} as const satisfies ToolcraftControlSectionSchema;

const materialSection = {
  controls: {
    finish: {
      applicability: always,
      defaultValue: "mercury",
      description:
        "Sets the base colour of the metal only. The sliders below are absolute values and do not change with the finish.",
      label: "Finish",
      options: [
        { label: "Mercury Silver", value: "mercury" },
        { label: "Eclipse Black", value: "eclipse" },
        { label: "Amber Gold", value: "amber" },
        { label: "Slate Titanium", value: "slate" },
      ],
      performanceReason: MATERIAL_REASON,
      performanceRole: "responsiveness",
      target: RING_TARGETS.finish,
      type: "select",
    },
    roughness: lookSlider(
      RING_TARGETS.roughness,
      "Surface",
      "Roughness of the metal. 0.05 is polished, 0.5 is satin. Mercury Silver is 0.11. Slate Titanium looks correct near 0.27.",
      0.05,
      0.5,
      0.005,
      MATERIAL_DEFAULTS.roughness,
      MATERIAL_REASON,
    ),
    brushed: lookSlider(
      RING_TARGETS.brushed,
      "Brushed grain",
      "Brushed satin steel: a rougher surface with soft highlights that run along the band. 0 is polished.",
      0,
      1,
      0.01,
      MATERIAL_DEFAULTS.brushed,
      MATERIAL_REASON,
    ),
    metalBrightness: lookSlider(
      RING_TARGETS.metalBrightness,
      "Metal brightness",
      "Multiplies the base colour of the finish.",
      0.4,
      1.1,
      0.01,
      MATERIAL_DEFAULTS.brightness,
      MATERIAL_REASON,
    ),
    metalTint: lookSlider(
      RING_TARGETS.metalTint,
      "Metal tint",
      "-1 makes the metal cooler, 1 makes it warmer.",
      -1,
      1,
      0.01,
      MATERIAL_DEFAULTS.tint,
      MATERIAL_REASON,
    ),
    glassReflection: lookSlider(
      RING_TARGETS.glassReflection,
      "Glass reflection",
      "Reflection strength of the black screen glass (Blender Specular IOR Level).",
      0,
      0.5,
      0.005,
      MATERIAL_DEFAULTS.glassReflection,
      MATERIAL_REASON,
    ),
    glassRoughness: lookSlider(
      RING_TARGETS.glassRoughness,
      "Glass roughness",
      "0 is a mirror glass. Higher values blur the reflection in the screen.",
      0,
      0.4,
      0.005,
      MATERIAL_DEFAULTS.glassRoughness,
      MATERIAL_REASON,
    ),
  },
  id: "material",
  title: "Material",
} as const satisfies ToolcraftControlSectionSchema;

/** Screens library: thumbnails of the built-in and the user's screens (src/ring/screen-library.tsx). */
export const screenLibraryControlType = defineToolcraftCustomControlType("screenLibrary");

const SCREEN_REASON = "Changes one texture of the screen glass in one small ring render.";

const screenSection = {
  controls: {
    screenUi: {
      applicability: always,
      defaultValue: SCREEN_OFF,
      description:
        "Click a screen to put it on the ring. Off keeps the black glass. Add your own screen images with + or by dropping files here (Mac app). The image is light inside the glass only, upright for the wearer, and the final render shows the same screen.",
      label: "Screen",
      orderRole: "primary",
      target: RING_TARGETS.screenUi,
      type: screenLibraryControlType,
    },
    screenFit: {
      applicability: always,
      defaultValue: "fill",
      description:
        "Fill covers the screen with the image (the glass cuts the edges). Fit shows the complete image inside the screen.",
      label: "Fit",
      options: [
        { label: "Fill", value: "fill" },
        { label: "Fit", value: "fit" },
      ],
      performanceReason: SCREEN_REASON,
      performanceRole: "responsiveness",
      target: RING_TARGETS.screenFit,
      type: "segmented",
    },
    screenOffsetX: lookSlider(
      RING_TARGETS.screenOffsetX,
      "Move right",
      "Moves the image on the glass, as a part of the screen width. Positive moves it to the right as the wearer reads the screen. The image is always cut at the glass edge.",
      -0.5,
      0.5,
      0.005,
      0,
      SCREEN_REASON,
    ),
    screenOffsetY: lookSlider(
      RING_TARGETS.screenOffsetY,
      "Move up",
      "Moves the image on the glass, as a part of the screen height. Positive moves it up as the wearer reads the screen (away from the toggle).",
      -0.5,
      0.5,
      0.005,
      0,
      SCREEN_REASON,
    ),
    screenScale: lookSlider(
      RING_TARGETS.screenScale,
      "Image scale",
      "1 is the size that the Fit setting gives.",
      0.2,
      3,
      0.01,
      1,
      SCREEN_REASON,
    ),
    screenRotation: lookSlider(
      RING_TARGETS.screenRotation,
      "Image angle",
      "Turns the image on the glass, counterclockwise as the wearer reads it. Use 90 or -90 for a screen image made in portrait.",
      -180,
      180,
      0.5,
      0,
      SCREEN_REASON,
      "°",
    ),
    screenBrightness: lookSlider(
      RING_TARGETS.screenBrightness,
      "Screen brightness",
      "Light of the screen UI. 1 is the default level, 0 is dark. Below about 100 px of screen width, small UI text does not read.",
      0,
      2,
      0.01,
      SCREEN_BRIGHTNESS_DEFAULT,
      SCREEN_REASON,
    ),
  },
  id: "screen",
  title: "Screen",
} as const satisfies ToolcraftControlSectionSchema;

const matchSection = {
  controls: {
    shadowStrength: lookSlider(
      RING_TARGETS.shadowStrength,
      "Shadow strength",
      "Darkness of the contact shadow on the skin.",
      0,
      1,
      0.01,
      SHADOW_DEFAULTS.strength,
      MATCH_REASON,
    ),
    shadowReach: lookSlider(
      RING_TARGETS.shadowReach,
      "Shadow reach",
      "Reach of the contact shadow, in percent of the finger width.",
      0,
      80,
      1,
      SHADOW_DEFAULTS.reachPct,
      MATCH_REASON,
      "%",
    ),
    gain: lookSlider(
      RING_TARGETS.gain,
      "Ring brightness",
      "Gain of the ring pixels. Use it to match the exposure of the photo.",
      0.4,
      2,
      0.01,
      MATCH_DEFAULTS.gain,
      MATCH_REASON,
    ),
    blackLevel: lookSlider(
      RING_TARGETS.blackLevel,
      "Black level",
      "Lifts the darkest ring pixels to the black of the photo.",
      0,
      0.15,
      0.001,
      MATCH_DEFAULTS.blackLevel,
      MATCH_REASON,
    ),
    grain: lookSlider(
      RING_TARGETS.grain,
      "Grain match",
      "Noise on the ring. 1 is the grain measured in the photo.",
      0,
      4,
      0.05,
      MATCH_DEFAULTS.grain,
      MATCH_REASON,
    ),
    edgeSoftness: lookSlider(
      RING_TARGETS.edgeSoftness,
      "Edge softness",
      "Softness of the ring outline, in photo pixels. Use it to match the edges in the photo. The inside of the ring (bezel lines, screen text) stays sharp.",
      0,
      3,
      0.05,
      MATCH_DEFAULTS.edgeSoftness,
      MATCH_REASON,
      "px",
    ),
  },
  id: "match",
  title: "Photo match",
} as const satisfies ToolcraftControlSectionSchema;

const finalSection = {
  controls: {
    showFinal: {
      applicability: always,
      defaultValue: true,
      description:
        "On: the canvas shows the last final render of this photo. Off: the canvas shows the live preview. Use it to compare.",
      label: "Show final render",
      target: RING_TARGETS.showFinal,
      type: "switch",
    },
    aiPass: {
      applicability: always,
      defaultValue: false,
      description:
        "Optional and off by default. The render server runs it only when RINGHER_AI_METAL_PASS=1 is set with your own image-edit CLI, reference image and prompt. An image model repaints the metal, then the result is locked to the ring outline. Without the setup the Blender result is the final image.",
      label: "AI metal pass (slow)",
      target: RING_TARGETS.aiPass,
      type: "switch",
    },
    finalActions: {
      actions: [
        { icon: "wand-sparkles", label: "Final render", value: RING_ACTIONS.finalRender, variant: "default" },
        { icon: "wand-sparkles", label: "Render all finishes", value: RING_ACTIONS.renderFinishes, variant: "outline" },
        { icon: "download-simple", label: "Save PNG", value: RING_ACTIONS.finalSave, variant: "outline" },
        { icon: "export", label: "Open folder", value: RING_ACTIONS.finalOpen, variant: "outline" },
      ],
      applicability: always,
      label: false,
      target: "final.actions",
      type: "actions",
    },
  },
  description:
    "Photoreal ring from Blender (Cycles) with the same pose. It takes about 30 seconds.",
  id: "final",
  title: "Final render",
} as const satisfies ToolcraftControlSectionSchema;

const backgroundSection = {
  controls: {
    includeBackground: {
      applicability: always,
      defaultValue: true,
      description: "Fills the area behind the photo in the preview and in runtime image exports.",
      label: "Include",
      target: "export.includeBackground",
      type: "switch",
    },
    background: {
      applicability: always,
      defaultValue: "#0F0F0F",
      label: false,
      target: "appearance.background",
      type: "color",
    },
  },
  id: "background",
  layoutGroups: [
    { columns: 2, controls: ["includeBackground", "background"], layout: "inline" },
  ],
  title: "Background",
} as const satisfies ToolcraftControlSectionSchema;

const outputSection = {
  controls: {
    output: {
      actions: [
        { icon: "download-simple", label: "PNG native", value: RING_ACTIONS.exportNative, variant: "secondary" },
        { icon: "download-simple", label: "PNG 2x", value: RING_ACTIONS.exportDouble, variant: "secondary" },
        { icon: "download", label: "Pose JSON", value: RING_ACTIONS.exportPose, variant: "secondary" },
      ],
      applicability: always,
      label: false,
      target: "output.actions",
      type: "panelActions",
    },
  },
  id: "output",
  title: "Output",
} as const satisfies ToolcraftControlSectionSchema;

export const appSchema = defineToolcraft({
  defaults: appDefaults,
  base: {
    canvas: {
      enabled: true,
      sizing: { mode: "intrinsic-media" },
      upload: true,
    },
    identity: appIdentity,
    panels: {
      controls: {
        sections: [
          sourceSection,
          fingerSection,
          fitSection,
          lightSection,
          materialSection,
          screenSection,
          matchSection,
          finalSection,
          backgroundSection,
          outputSection,
        ],
        title: "Controls",
      },
    },
    persistence: {
      additionalValueTargets: [RING_TARGETS.marks, RING_TARGETS.rings, RING_TARGETS.finalResults],
      storage: "localStorage",
    },
    settingsTransfer: {
      additionalValueTargets: [RING_TARGETS.marks, RING_TARGETS.rings],
      enabled: "auto",
    },
    toolbar: {
      history: true,
      radar: true,
      zoom: true,
    },
  },
  modules: [mediaSourceModule(), imageExportModule()],
});
