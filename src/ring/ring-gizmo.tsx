import * as React from "react";

import { useToolcraftDispatch, useToolcraftSelector } from "@/toolcraft/runtime/react";

import { getBridge } from "./host";
import {
  anglesForRotation,
  axisAngle,
  fingerImageFrame,
  focalPx,
  multiplyRotations,
  projectToImage,
  RING_HOLE_CENTRE_MM,
  transformPoint,
  type CameraSpec,
  type Mat3,
  type RingPose,
  type Vec2,
  type Vec3,
} from "./pose";
import styles from "./ring-canvas.module.css";
import type { RingSceneState } from "./ring-state";
import { RING_TARGETS } from "./ring-targets";
import {
  DEFAULT_SCREEN_LABEL,
  labelCentreMm,
  labelCornersMm,
  labelHalfSizeMm,
  SCREEN_CANVAS_MM,
  type ScreenLabelTransform,
} from "./screen-label";

type Mode = "move" | "size" | "tilt" | "axisX" | "axisY" | "axisZ" | "view" | "free";
type LabelMode = "labelMove" | "labelScale" | "labelRotate";

/** Screen label values. Read with safe defaults. */
const SCREEN_VALUES = {
  fit: "screen.fit",
  offsetX: "screen.offsetX",
  offsetY: "screen.offsetY",
  rotation: "screen.rotation",
  scale: "screen.scale",
  ui: "screen.ui",
} as const;
/** Top of the screen glass in ring-local mm (CAD as built). The ring size moves the head along +Z. */
const GLASS_TOP_MM = 16.8;
const CANVAS_W_MM = SCREEN_CANVAS_MM.x[1] - SCREEN_CANVAS_MM.x[0];
const CANVAS_H_MM = SCREEN_CANVAS_MM.y[1] - SCREEN_CANVAS_MM.y[0];
const LABEL_SCALE_RANGE = [0.2, 3] as const;
/** Two presses closer than this (ms) on the same handle are a double-click. */
const DOUBLE_CLICK_MS = 350;

type LabelDrag = Readonly<{
  mode: LabelMode;
  pointerId: number;
  gesture: string;
  /** Pointer on the glass at the start, ring-local mm. */
  hit: Vec2;
  label: ScreenLabelTransform;
}>;

const wrapDeg = (d: number): number => {
  const w = ((((d + 180) % 360) + 360) % 360) - 180;
  return w === -180 && d > 0 ? 180 : w;
};

const finite = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Image px of a ring-local point on the glass top. The head rides on the band: a pure +Z shift. */
function glassToImage(pose: RingPose, camera: CameraSpec, p: Vec2): Vec2 {
  return projectToImage(camera, transformPoint(pose.matrix, [p[0], p[1], GLASS_TOP_MM + pose.ringShiftMm]));
}

/**
 * Ring-local mm (x, y) where the camera ray through an image px meets the glass plane,
 * or null when the ray runs almost along the glass or meets it behind the camera.
 */
function imageToGlass(pose: RingPose, camera: CameraSpec, px: Vec2): Vec2 | null {
  const f = focalPx(camera);
  const d: Vec3 = [(px[0] - camera.width / 2) / f, -(px[1] - camera.height / 2) / f, -1];
  const [ax, ay, n] = pose.rotation;
  const m = pose.matrix;
  const t0: Vec3 = [m[12], m[13], m[14]];
  const z = GLASS_TOP_MM + pose.ringShiftMm;
  const o: Vec3 = [t0[0] + n[0] * z, t0[1] + n[1] * z, t0[2] + n[2] * z];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const denom = dot(n, d);
  if (Math.abs(denom) < 0.02 * Math.hypot(d[0], d[1], d[2])) return null;
  const t = dot(n, o) / denom;
  if (!(t > 0)) return null;
  const rel: Vec3 = [d[0] * t - t0[0], d[1] * t - t0[1], d[2] * t - t0[2]];
  return [dot(ax, rel), dot(ay, rel)];
}

function insidePolygon(p: Vec2, polygon: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
type AxisMode = "axisX" | "axisY" | "axisZ";

/** Radius of the rotation rings around the ring, mm. */
const RING_GIZMO_RADIUS_MM = 17;
const AXIS_INDEX: Record<AxisMode, 0 | 1 | 2> = { axisX: 0, axisY: 1, axisZ: 2 };
const AXIS_LABEL: Record<AxisMode, string> = { axisX: "Roll ring", axisY: "Tilt ring", axisZ: "Twist ring" };

type Drag = Readonly<{
  mode: Mode;
  pointerId: number;
  gesture: string;
  start: Vec2;
  centre: Vec2;
  station: number;
  across: number;
  size: number;
  twist: number;
  roll: number;
  tilt: number;
  /** Ring rotation at the start of a rotation drag (camera space). */
  rotation: Mat3;
  /** Rotation axis (camera space) and screen tangent (px per radian) for a ring drag. */
  axis: Vec3 | null;
  tangent: Vec2 | null;
}>;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round = (v: number, step: number): number => Number((Math.round(v / step) * step).toFixed(4));

/**
 * Selects the live ring with a click and adjusts it on the canvas.
 * - Drag the ring: moves it along the finger (Station) and across the finger.
 * - Shift + drag the ring: Roll (left and right) and Tilt (up and down).
 * - Rotation rings, as in KeyShot: red turns about the finger axis (Roll),
 *   green about the toggle axis (Tilt), blue about the screen normal (Twist),
 *   the outer white ring about the view direction.
 * - Option (Alt) + drag the ring: free 3D rotation (trackball).
 * - Square handle: Size.
 * - R turns the selected ring 180 degrees (the toggle goes to the other side).
 * - Arrow keys nudge the selected ring. Escape or a click elsewhere deselects.
 * - Delete or Backspace removes the selected ring (not in label mode). The last ring stays.
 *
 * Many rings in one photo (ring-canvas.tsx, ring-hits.tsx, ring-strip.tsx):
 * - The gizmo is on the active ring only. Click another ring to make it active; its gizmo starts selected.
 *   A click during a drag does not change the ring.
 * - Ring chips beside the compare bar: 1, 2, 3 select a ring, + adds a ring (then place its marks).
 * - Faint dots on detected index fingers: click a dot to put a ring there (the empty active ring
 *   takes the marks, else a new ring). Dots hide during compare and during a drag.
 *
 * Screen label (KeyShot-style label handles, only when a screen UI is on):
 * - Double-click the screen, or press L with the ring selected, to edit the label.
 *   Escape, L again, or a click on the ring outside the label goes back to the ring.
 * - The outline is the label quad on the glass: it follows the ring pose and size.
 *   The dashed quad is the glass canvas.
 * - Drag inside the label: move it on the glass (solved in the glass plane, so the
 *   label stays under the cursor). Shift keeps the move on one label axis.
 * - Drag a corner: uniform scale about the label centre (Shift snaps to 0.1).
 * - Drag the round handle above the top edge: rotate (Shift snaps to 15 degrees).
 * - Arrow keys nudge the label (Shift = 10x). [ and ] rotate it by 1 degree (Shift 15).
 *   The minus and = keys scale it by 2 percent.
 * - Double-click inside the label, a corner or the rotate handle to reset the move,
 *   the scale or the rotation. 0 resets the whole label transform.
 * - Ring rotation rings and the size handle hide in label mode.
 *
 * Canvas keys outside the gizmo (compare-look-bar.tsx, compare-keys.ts):
 * - Hold \ (backslash), or hold the compare button: only the photo shows. The gizmo hides.
 * - Cmd+Shift+C copies the look (look, light, material, match). Cmd+Shift+V pastes it.
 */
export function RingGizmo({
  onDelete,
  onDragChange,
  scene,
  startSelected = false,
  chooseTick = 0,
  worldPerPhotoPx,
}: {
  /** Delete or Backspace with the ring selected. */
  onDelete?: () => void;
  /** True while a ring or label drag is active. */
  onDragChange?: (dragging: boolean) => void;
  scene: RingSceneState;
  /** The gizmo starts selected (the ring was just chosen on the canvas). */
  startSelected?: boolean;
  /** Goes up at each ring choice (chip or click). A change after mount selects the gizmo. */
  chooseTick?: number;
  worldPerPhotoPx: number;
}): React.JSX.Element | null {
  const dispatch = useToolcraftDispatch();
  const zoom = useToolcraftSelector((state) => state.canvas.zoom / 100);
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const dragRef = React.useRef<Drag | null>(null);
  const labelDragRef = React.useRef<LabelDrag | null>(null);
  const lastPressRef = React.useRef<{ at: number; target: string; p: Vec2 } | null>(null);
  const [selected, setSelected] = React.useState(startSelected);
  const mountTickRef = React.useRef(chooseTick);
  React.useEffect(() => {
    if (chooseTick !== mountTickRef.current) setSelected(true);
  }, [chooseTick]);
  const dragChangeRef = React.useRef(onDragChange);
  dragChangeRef.current = onDragChange;
  const deleteRef = React.useRef(onDelete);
  deleteRef.current = onDelete;
  // A drag that ends with the unmount (the ring was removed or swapped) must not stay active.
  React.useEffect(() => () => dragChangeRef.current?.(false), []);
  const [labelModeOn, setLabelModeOn] = React.useState(false);
  const { adjust, camera, pose, stored } = scene;
  const flipped = useToolcraftSelector((state) => state.values[RING_TARGETS.flipToggle] === true);
  const unit = 1 / Math.max(1e-6, worldPerPhotoPx * zoom);

  // Screen label values, read raw: "custom:<id>" screens are valid values too.
  const uiValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.ui]);
  const offsetXValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.offsetX]);
  const offsetYValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.offsetY]);
  const scaleValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.scale]);
  const rotationValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.rotation]);
  const fitValue = useToolcraftSelector((state) => state.values[SCREEN_VALUES.fit]);
  const ui = typeof uiValue === "string" && uiValue !== "" ? uiValue : "off";
  const uiOn = ui !== "off";
  const label = React.useMemo<ScreenLabelTransform>(
    () => ({
      fit: fitValue === "fit" ? "fit" : "fill",
      offsetX: finite(offsetXValue, DEFAULT_SCREEN_LABEL.offsetX),
      offsetY: finite(offsetYValue, DEFAULT_SCREEN_LABEL.offsetY),
      rotationDeg: finite(rotationValue, DEFAULT_SCREEN_LABEL.rotationDeg),
      scale: finite(scaleValue, DEFAULT_SCREEN_LABEL.scale),
    }),
    [fitValue, offsetXValue, offsetYValue, rotationValue, scaleValue],
  );
  const labelMode = labelModeOn && selected && uiOn;

  // Image aspect: built-in screens are made for the canvas (0 = the canvas aspect).
  // Library screens give their size through the Mac app bridge.
  const [libraryAspects, setLibraryAspects] = React.useState<Readonly<Record<string, number>>>({});
  const [libraryTick, setLibraryTick] = React.useState(0);
  const customId = ui.startsWith("custom:") ? ui.slice("custom:".length) : null;
  React.useEffect(() => {
    const bridge = getBridge();
    if (!bridge?.onCommand) return;
    return bridge.onCommand((command) => {
      if (command.type === "screens-changed") setLibraryTick((tick) => tick + 1);
    });
  }, []);
  React.useEffect(() => {
    const list = getBridge()?.listScreens;
    if (!customId || !list) return;
    let live = true;
    list()
      .then((screens) => {
        if (!live) return;
        const next: Record<string, number> = {};
        for (const item of screens) if (item.width > 0 && item.height > 0) next[item.id] = item.width / item.height;
        setLibraryAspects(next);
      })
      .catch(() => {
        // No library: the canvas aspect stays in use.
      });
    return () => {
      live = false;
    };
  }, [customId, libraryTick]);
  const imageAspect = customId ? (libraryAspects[customId] ?? 0) : 0;

  // Label mode ends when the ring is deselected or the screen is turned off.
  React.useEffect(() => {
    if (!selected || !uiOn) setLabelModeOn(false);
  }, [selected, uiOn]);

  const setLabel = React.useCallback(
    (next: Partial<ScreenLabelTransform>, gesture: string, text: string) => {
      const write = (target: string, value: number) =>
        dispatch({ history: "merge", historyGroup: gesture, label: text, target, type: "controls.setValue", value });
      if (next.offsetX !== undefined) write(SCREEN_VALUES.offsetX, round(clamp(next.offsetX, -0.5, 0.5), 0.0001));
      if (next.offsetY !== undefined) write(SCREEN_VALUES.offsetY, round(clamp(next.offsetY, -0.5, 0.5), 0.0001));
      if (next.scale !== undefined) write(SCREEN_VALUES.scale, round(clamp(next.scale, ...LABEL_SCALE_RANGE), 0.001));
      if (next.rotationDeg !== undefined) write(SCREEN_VALUES.rotation, round(wrapDeg(next.rotationDeg), 0.1));
    },
    [dispatch],
  );

  const set = React.useCallback(
    (target: string, value: number, gesture: string, label: string) => {
      dispatch({ history: "merge", historyGroup: gesture, label, target, type: "controls.setValue", value });
    },
    [dispatch],
  );

  // The final render hides the live ring. Show the live ring when the user adjusts it.
  const showLive = React.useCallback(() => {
    dispatch({ target: RING_TARGETS.showFinal, type: "controls.setValue", value: false });
  }, [dispatch]);

  // Deselect on Escape or on a click outside the ring. Arrow keys nudge.
  React.useEffect(() => {
    if (!selected) return;
    const onDown = (event: PointerEvent) => {
      // The compare and look buttons keep the selection.
      if (!(event.target instanceof Element) || !event.target.closest("[data-ring-gizmo], [data-ring-keep-selection]")) setSelected(false);
    };
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
      if ((event.key === "Delete" || event.key === "Backspace") && plain && !event.shiftKey && !labelMode) {
        if (event.repeat || !deleteRef.current) return;
        event.preventDefault();
        deleteRef.current();
        return;
      }
      if (event.key === "Escape") {
        // Escape leaves label mode first, then deselects the ring.
        if (labelMode) setLabelModeOn(false);
        else setSelected(false);
        return;
      }
      if ((event.key === "l" || event.key === "L") && plain) {
        if (!uiOn) return;
        event.preventDefault();
        showLive();
        setLabelModeOn(!labelMode);
        return;
      }
      if (labelMode && pose) {
        const gesture = `label-key-${Date.now()}`;
        if (event.key === "0" && plain) {
          event.preventDefault();
          setLabel({ offsetX: 0, offsetY: 0, rotationDeg: 0, scale: 1 }, gesture, "Reset screen label");
          return;
        }
        if ((event.key === "[" || event.key === "]" || event.key === "{" || event.key === "}") && plain) {
          event.preventDefault();
          const sign = event.key === "[" || event.key === "{" ? 1 : -1; // [ turns counterclockwise in the image
          const step = event.shiftKey ? 15 : 1;
          const turned = event.shiftKey ? Math.round(label.rotationDeg / 15) * 15 + sign * step : label.rotationDeg + sign * step;
          setLabel({ rotationDeg: turned }, gesture, "Rotate screen label");
          return;
        }
        if ((event.key === "-" || event.key === "_" || event.key === "=" || event.key === "+") && plain) {
          event.preventDefault();
          const factor = event.key === "-" || event.key === "_" ? 1 / 1.02 : 1.02;
          setLabel({ scale: label.scale * factor }, gesture, "Scale screen label");
          return;
        }
        const labelArrows: Record<string, Vec2> = { ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1] };
        const labelStep = labelArrows[event.key];
        if (labelStep) {
          // One screen pixel (ten with Shift), measured on the glass under the label centre.
          event.preventDefault();
          const px = (event.shiftKey ? 10 : 1) * unit;
          const centreMm = labelCentreMm(label);
          const centrePx = glassToImage(pose, camera, centreMm);
          const hit = imageToGlass(pose, camera, [centrePx[0] + labelStep[0] * px, centrePx[1] + labelStep[1] * px]);
          if (!hit) return;
          setLabel(
            {
              offsetX: label.offsetX + (hit[0] - centreMm[0]) / CANVAS_W_MM,
              offsetY: label.offsetY + (hit[1] - centreMm[1]) / CANVAS_H_MM,
            },
            gesture,
            "Nudge screen label",
          );
          return;
        }
      }
      if ((event.key === "r" || event.key === "R") && plain) {
        // R turns the selected ring 180 degrees: the toggle goes to the other side.
        event.preventDefault();
        showLive();
        dispatch({ label: "Rotate ring 180°", target: RING_TARGETS.flipToggle, type: "controls.setValue", value: !flipped });
        return;
      }
      const arrows: Record<string, Vec2> = { ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1] };
      const step = arrows[event.key];
      if (!step || !pose || !stored.base || !stored.joint) return;
      event.preventDefault();
      const px = (event.shiftKey ? 10 : 1) * unit; // one screen pixel, or ten with Shift
      const { dir, length } = fingerImageFrame({ base: stored.base, joint: stored.joint });
      const d: Vec2 = [step[0] * px, step[1] * px];
      const gesture = `ring-nudge-${Date.now()}`;
      showLive();
      set(RING_TARGETS.station, clamp(round(adjust.station + (d[0] * dir[0] + d[1] * dir[1]) / length, 0.001), 0, 1), gesture, "Nudge ring");
      const across = (d[0] * pose.thumbDirImg[0] + d[1] * pose.thumbDirImg[1]) / pose.pxPerMm;
      set(RING_TARGETS.across, clamp(round(adjust.acrossMm + across, 0.01), -8, 8), gesture, "Nudge ring");
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [
    adjust.acrossMm,
    adjust.station,
    camera,
    dispatch,
    flipped,
    label,
    labelMode,
    pose,
    selected,
    set,
    setLabel,
    showLive,
    stored.base,
    stored.joint,
    uiOn,
    unit,
  ]);

  if (!pose || !stored.base || !stored.joint) return null;

  const hole = pose.projected.holeCentre;
  const screen = pose.projected.screenCentre;
  const centre: Vec2 = [(hole[0] + screen[0]) / 2, (hole[1] + screen[1]) / 2];
  const radius = Math.max(13 * pose.pxPerMm, Math.hypot(screen[0] - hole[0], screen[1] - hole[1]) / 2 + 11 * pose.pxPerMm);
  const { dir, length } = fingerImageFrame({ base: stored.base, joint: stored.joint });
  const sizeHandle: Vec2 = [centre[0] + pose.thumbDirImg[0] * radius, centre[1] + pose.thumbDirImg[1] * radius];

  // Rotation rings: circles in 3D about the hole centre, projected with the photo camera.
  const ringCentre = transformPoint(pose.matrix, RING_HOLE_CENTRE_MM);
  const ringCentrePx = projectToImage(camera, ringCentre);
  const axes = pose.rotation; // columns: ring X, Y, Z in camera space
  const circlePoint = (index: 0 | 1 | 2, theta: number): Vec3 => {
    // (u, v, axis) is right handed, so a larger theta is a positive turn about the axis.
    const u = axes[(index + 1) % 3];
    const v = axes[(index + 2) % 3];
    const c = Math.cos(theta) * RING_GIZMO_RADIUS_MM;
    const k = Math.sin(theta) * RING_GIZMO_RADIUS_MM;
    return [ringCentre[0] + u[0] * c + v[0] * k, ringCentre[1] + u[1] * c + v[1] * k, ringCentre[2] + u[2] * c + v[2] * k];
  };
  const circlePx = (index: 0 | 1 | 2, theta: number): Vec2 => projectToImage(camera, circlePoint(index, theta));
  const ringPath = (index: 0 | 1 | 2): string => {
    const points: string[] = [];
    for (let i = 0; i <= 96; i += 1) {
      const q = circlePx(index, (i / 96) * Math.PI * 2);
      points.push(`${q[0].toFixed(2)},${q[1].toFixed(2)}`);
    }
    return points.join(" ");
  };
  let gizmoRadiusPx = 0;
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 24; j += 1) {
      const q = circlePx(i as 0 | 1 | 2, (j / 24) * Math.PI * 2);
      gizmoRadiusPx = Math.max(gizmoRadiusPx, Math.hypot(q[0] - ringCentrePx[0], q[1] - ringCentrePx[1]));
    }
  }
  const viewRadius = gizmoRadiusPx + 14 * unit;

  const toPhoto = (event: React.PointerEvent): Vec2 | null => {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return [p.x, p.y];
  };

  // Screen label geometry: the label quad and the glass canvas, projected on the photo.
  const labelCorners = labelCornersMm(label, imageAspect);
  const labelCornersPx = labelCorners.map((q) => glassToImage(pose, camera, q));
  const glassCornersPx = (
    [
      [SCREEN_CANVAS_MM.x[0], SCREEN_CANVAS_MM.y[1]],
      [SCREEN_CANVAS_MM.x[1], SCREEN_CANVAS_MM.y[1]],
      [SCREEN_CANVAS_MM.x[1], SCREEN_CANVAS_MM.y[0]],
      [SCREEN_CANVAS_MM.x[0], SCREEN_CANVAS_MM.y[0]],
    ] as const
  ).map((q) => glassToImage(pose, camera, q));
  const labelCentre = labelCentreMm(label);
  const labelCentrePx = glassToImage(pose, camera, labelCentre);
  const [, labelHalfH] = labelHalfSizeMm(label, imageAspect);
  const labelAngle = (label.rotationDeg * Math.PI) / 180;
  const topMidPx = glassToImage(pose, camera, [
    labelCentre[0] - Math.sin(labelAngle) * labelHalfH,
    labelCentre[1] + Math.cos(labelAngle) * labelHalfH,
  ]);
  const upPx: Vec2 = (() => {
    const v: Vec2 = [topMidPx[0] - labelCentrePx[0], topMidPx[1] - labelCentrePx[1]];
    const l = Math.hypot(v[0], v[1]);
    return l > 1e-3 ? [v[0] / l, v[1] / l] : [0, -1];
  })();
  const rotateHandlePx: Vec2 = [topMidPx[0] + upPx[0] * 26 * unit, topMidPx[1] + upPx[1] * 26 * unit];
  // The glass faces the camera when the label corners run clockwise on the photo (y down).
  const glassFacing = (() => {
    let area = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = glassCornersPx[i];
      const b = glassCornersPx[(i + 1) % 4];
      area += a[0] * b[1] - b[0] * a[1];
    }
    return area > 0;
  })();
  const polygonPoints = (points: readonly Vec2[]) => points.map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join(" ");

  /** True when this press is the second press of a double-click on the same target. */
  const isDoublePress = (target: string, p: Vec2): boolean => {
    const now = performance.now();
    const last = lastPressRef.current;
    const double = last !== null && last.target === target && now - last.at < DOUBLE_CLICK_MS && Math.hypot(p[0] - last.p[0], p[1] - last.p[1]) < 8 * unit;
    lastPressRef.current = double ? null : { at: now, p, target };
    return double;
  };

  const capture = (event: React.PointerEvent<SVGElement>) => {
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A scripted pointer cannot be captured.
    }
  };

  const startLabel = (mode: LabelMode, event: React.PointerEvent<SVGElement>) => {
    if (event.button !== 0) return;
    const p = toPhoto(event);
    if (!p) return;
    capture(event);
    showLive();
    if (isDoublePress(mode, p)) {
      // Double-click resets the part of the transform this handle edits.
      labelDragRef.current = null;
      const gesture = `label-reset-${Date.now()}`;
      if (mode === "labelMove") setLabel({ offsetX: 0, offsetY: 0 }, gesture, "Reset label position");
      else if (mode === "labelScale") setLabel({ scale: 1 }, gesture, "Reset label scale");
      else setLabel({ rotationDeg: 0 }, gesture, "Reset label rotation");
      return;
    }
    const hit = imageToGlass(pose, camera, p);
    if (!hit) return;
    labelDragRef.current = { gesture: `label-${mode}-${Date.now()}`, hit, label, mode, pointerId: event.pointerId };
    dragChangeRef.current?.(true);
  };

  const moveLabel = (event: React.PointerEvent<SVGElement>) => {
    const drag = labelDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const p = toPhoto(event);
    if (!p) return;
    const hit = imageToGlass(pose, camera, p);
    if (!hit) return;
    const start0 = drag.label;
    const c = labelCentreMm(start0);
    if (drag.mode === "labelMove") {
      let dx = hit[0] - drag.hit[0];
      let dy = hit[1] - drag.hit[1];
      if (event.shiftKey) {
        // Keep the move on the label axis nearest to the drag.
        const a = (start0.rotationDeg * Math.PI) / 180;
        const u: Vec2 = [Math.cos(a), Math.sin(a)];
        const du = dx * u[0] + dy * u[1];
        const dv = -dx * u[1] + dy * u[0];
        if (Math.abs(du) >= Math.abs(dv)) {
          dx = du * u[0];
          dy = du * u[1];
        } else {
          dx = -dv * u[1];
          dy = dv * u[0];
        }
      }
      setLabel(
        { offsetX: start0.offsetX + dx / CANVAS_W_MM, offsetY: start0.offsetY + dy / CANVAS_H_MM },
        drag.gesture,
        "Move screen label",
      );
    } else if (drag.mode === "labelScale") {
      const r0 = Math.max(1e-3, Math.hypot(drag.hit[0] - c[0], drag.hit[1] - c[1]));
      const r1 = Math.hypot(hit[0] - c[0], hit[1] - c[1]);
      let scale = start0.scale * (r1 / r0);
      if (event.shiftKey) scale = Math.round(scale * 10) / 10;
      setLabel({ scale }, drag.gesture, "Scale screen label");
    } else {
      const a0 = Math.atan2(drag.hit[1] - c[1], drag.hit[0] - c[0]);
      const a1 = Math.atan2(hit[1] - c[1], hit[0] - c[0]);
      let rotationDeg = start0.rotationDeg + wrapDeg(((a1 - a0) * 180) / Math.PI);
      if (event.shiftKey) rotationDeg = Math.round(rotationDeg / 15) * 15;
      setLabel({ rotationDeg }, drag.gesture, "Rotate screen label");
    }
  };

  const endLabel = (event: React.PointerEvent<SVGElement>) => {
    if (labelDragRef.current?.pointerId === event.pointerId) {
      labelDragRef.current = null;
      dragChangeRef.current?.(false);
    }
  };

  const labelHandlers = (mode: LabelMode) => ({
    "data-ring-gizmo": mode,
    "data-toolcraft-canvas-handle": "",
    onPointerCancel: endLabel,
    onPointerDown: (event: React.PointerEvent<SVGElement>) => startLabel(mode, event),
    onPointerMove: moveLabel,
    onPointerUp: endLabel,
  });

  const start = (mode: Mode, event: React.PointerEvent<SVGElement>) => {
    if (event.button !== 0) return;
    const p = toPhoto(event);
    if (!p) return;
    if (labelMode && mode === "move") {
      // A click on the ring outside the label goes back to the ring handles.
      event.stopPropagation();
      event.preventDefault();
      setLabelModeOn(false);
      return;
    }
    // Any ring handle counts: the rotation rings cross the screen once the ring is selected.
    if (isDoublePress("ring", p) && uiOn && insidePolygon(p, glassCornersPx)) {
      // Double-click on the screen: edit the screen label.
      event.stopPropagation();
      event.preventDefault();
      dragRef.current = null;
      setSelected(true);
      setLabelModeOn(true);
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A scripted pointer cannot be captured.
    }
    setSelected(true);
    showLive();
    let axis: Vec3 | null = null;
    let tangent: Vec2 | null = null;
    if (mode === "axisX" || mode === "axisY" || mode === "axisZ") {
      const index = AXIS_INDEX[mode];
      axis = axes[index];
      // The grabbed place on the ring, and how far the screen point moves for one radian there.
      let best = 0;
      let bestDistance = Infinity;
      for (let i = 0; i < 180; i += 1) {
        const theta = (i / 180) * Math.PI * 2;
        const q = circlePx(index, theta);
        const distance = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = theta;
        }
      }
      const e = 0.02;
      const a = circlePx(index, best - e);
      const b = circlePx(index, best + e);
      tangent = [(b[0] - a[0]) / (2 * e), (b[1] - a[1]) / (2 * e)];
      // A ring seen edge-on is a line, and its ends barely move on screen. There, use the
      // screen motion of the ring point nearest to the camera (KeyShot does the same).
      let near = 0;
      let nearZ = -Infinity;
      for (let i = 0; i < 180; i += 1) {
        const theta = (i / 180) * Math.PI * 2;
        const z = circlePoint(index, theta)[2];
        if (z > nearZ) {
          nearZ = z;
          near = theta;
        }
      }
      const na = circlePx(index, near - e);
      const nb = circlePx(index, near + e);
      const nearTangent: Vec2 = [(nb[0] - na[0]) / (2 * e), (nb[1] - na[1]) / (2 * e)];
      if (Math.hypot(...tangent) < 0.5 * Math.hypot(...nearTangent)) tangent = nearTangent;
    }
    dragRef.current = {
      across: adjust.acrossMm,
      axis,
      rotation: pose.rotation,
      tangent,
      centre,
      gesture: `ring-${mode}-${Date.now()}`,
      mode: mode === "move" && event.altKey ? "free" : mode === "move" && event.shiftKey ? "tilt" : mode,
      pointerId: event.pointerId,
      roll: adjust.rollDeg,
      size: adjust.sizeFactor,
      start: p,
      station: adjust.station,
      tilt: adjust.tiltDeg,
      twist: adjust.twistDeg,
    };
    dragChangeRef.current?.(true);
  };

  const move = (event: React.PointerEvent<SVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const p = toPhoto(event);
    if (!p) return;
    const d: Vec2 = [p[0] - drag.start[0], p[1] - drag.start[1]];
    const g = drag.gesture;
    if (drag.mode === "move") {
      const along = d[0] * dir[0] + d[1] * dir[1];
      const across = (d[0] * pose.thumbDirImg[0] + d[1] * pose.thumbDirImg[1]) / pose.pxPerMm;
      set(RING_TARGETS.station, clamp(round(drag.station + along / length, 0.001), 0, 1), g, "Move ring");
      set(RING_TARGETS.across, clamp(round(drag.across + across, 0.01), -8, 8), g, "Move ring");
    } else if (drag.mode === "tilt") {
      // Shift + drag: screen-space left and right = Roll, up and down = Tilt. 1 degree per 2 screen px.
      const sx = d[0] / unit;
      const sy = d[1] / unit;
      set(RING_TARGETS.roll, clamp(round(drag.roll + sx / 2, 0.5), -180, 180), g, "Roll ring");
      set(RING_TARGETS.tilt, clamp(round(drag.tilt - sy / 2, 0.5), -180, 180), g, "Tilt ring");
    } else if (drag.mode === "axisX" || drag.mode === "axisY" || drag.mode === "axisZ" || drag.mode === "view" || drag.mode === "free") {
      let turn: Mat3;
      if (drag.mode === "view") {
        // About the view ray through the ring: screen angle around the ring centre.
        const a0 = Math.atan2(drag.start[1] - ringCentrePx[1], drag.start[0] - ringCentrePx[0]);
        const a1 = Math.atan2(p[1] - ringCentrePx[1], p[0] - ringCentrePx[0]);
        let delta = a1 - a0;
        if (delta > Math.PI) delta -= 2 * Math.PI;
        if (delta < -Math.PI) delta += 2 * Math.PI;
        const toCamera: Vec3 = [-ringCentre[0], -ringCentre[1], -ringCentre[2]];
        turn = axisAngle(toCamera, -delta);
      } else if (drag.mode === "free") {
        // Trackball: drag right turns the front to the right, drag down turns it down.
        const amount = Math.hypot(d[0], d[1]);
        if (amount < 1e-6) return;
        turn = axisAngle([d[1], d[0], 0], amount / Math.max(1, gizmoRadiusPx));
      } else {
        const t = drag.tangent ?? [1, 0];
        const angle = (d[0] * t[0] + d[1] * t[1]) / Math.max(1e-6, t[0] * t[0] + t[1] * t[1]);
        turn = axisAngle(drag.axis ?? [0, 0, 1], angle);
      }
      const angles = anglesForRotation(pose, multiplyRotations(turn, drag.rotation), {
        rollDeg: adjust.rollDeg,
        tiltDeg: adjust.tiltDeg,
        twistDeg: adjust.twistDeg,
      });
      const label = drag.mode === "view" || drag.mode === "free" ? "Rotate ring" : AXIS_LABEL[drag.mode];
      set(RING_TARGETS.tilt, round(angles.tiltDeg, 0.1), g, label);
      set(RING_TARGETS.roll, round(angles.rollDeg, 0.1), g, label);
      set(RING_TARGETS.twist, round(angles.twistDeg, 0.1), g, label);
    } else {
      const r0 = Math.max(1, Math.hypot(drag.start[0] - drag.centre[0], drag.start[1] - drag.centre[1]));
      const r1 = Math.hypot(p[0] - drag.centre[0], p[1] - drag.centre[1]);
      set(RING_TARGETS.size, clamp(round(drag.size * (r1 / r0), 0.005), 0.7, 1.1), g, "Resize ring");
    }
  };

  const end = (event: React.PointerEvent<SVGElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      dragChangeRef.current?.(false);
    }
  };

  const handlers = (mode: Mode) => ({
    "data-ring-gizmo": mode,
    "data-toolcraft-canvas-handle": "",
    onPointerCancel: end,
    onPointerDown: (event: React.PointerEvent<SVGElement>) => start(mode, event),
    onPointerMove: move,
    onPointerUp: end,
  });

  return (
    <svg
      className={styles.overlay}
      data-ring-label-mode={labelMode ? "true" : "false"}
      data-ring-selected={selected ? "true" : "false"}
      ref={svgRef}
      viewBox={`0 0 ${camera.width} ${camera.height}`}
    >
      <circle
        className={selected ? styles.ringSelected : styles.ringHit}
        cx={centre[0]}
        cy={centre[1]}
        r={radius}
        strokeDasharray={`${6 * unit} ${4 * unit}`}
        strokeWidth={1.5 * unit}
        {...handlers("move")}
      />
      {selected && !labelMode ? (
        <>
          <circle
            className={styles.viewRing}
            cx={ringCentrePx[0]}
            cy={ringCentrePx[1]}
            r={viewRadius}
            strokeWidth={1.5 * unit}
          />
          <circle
            className={styles.axisHit}
            cx={ringCentrePx[0]}
            cy={ringCentrePx[1]}
            r={viewRadius}
            strokeWidth={10 * unit}
            {...handlers("view")}
          />
          {(["axisX", "axisY", "axisZ"] as const).map((mode) => (
            <g className={styles.axisGroup} key={mode}>
              <polyline
                className={`${styles.axisLine} ${styles[mode]}`}
                points={ringPath(AXIS_INDEX[mode])}
                strokeWidth={2 * unit}
              />
              <polyline
                className={styles.axisHit}
                points={ringPath(AXIS_INDEX[mode])}
                strokeWidth={10 * unit}
                {...handlers(mode)}
              />
            </g>
          ))}
          <rect
            className={`${styles.handle} ${styles.resize}`}
            height={10 * unit}
            strokeWidth={1.5 * unit}
            width={10 * unit}
            x={sizeHandle[0] - 5 * unit}
            y={sizeHandle[1] - 5 * unit}
            {...handlers("size")}
          />
        </>
      ) : null}
      {labelMode ? (
        <g
          className={glassFacing ? styles.labelGroup : `${styles.labelGroup} ${styles.labelBack}`}
          data-screen-label={JSON.stringify({
            corners: labelCornersPx.map((q) => [round(q[0], 0.01), round(q[1], 0.01)]),
            glass: glassCornersPx.map((q) => [round(q[0], 0.01), round(q[1], 0.01)]),
            offsetX: label.offsetX,
            offsetY: label.offsetY,
            rotation: label.rotationDeg,
            rotateHandle: [round(rotateHandlePx[0], 0.01), round(rotateHandlePx[1], 0.01)],
            scale: label.scale,
          })}
        >
          <polygon
            className={styles.labelGlass}
            points={polygonPoints(glassCornersPx)}
            strokeDasharray={`${4 * unit} ${3 * unit}`}
            strokeWidth={1 * unit}
          />
          <polygon
            className={styles.labelBody}
            points={polygonPoints(labelCornersPx)}
            strokeWidth={1.5 * unit}
            {...labelHandlers("labelMove")}
          />
          <line
            className={styles.labelStem}
            strokeWidth={1.25 * unit}
            x1={topMidPx[0]}
            x2={rotateHandlePx[0]}
            y1={topMidPx[1]}
            y2={rotateHandlePx[1]}
          />
          <path
            className={styles.labelCross}
            d={`M ${labelCentrePx[0] - 5 * unit} ${labelCentrePx[1]} H ${labelCentrePx[0] + 5 * unit} M ${labelCentrePx[0]} ${labelCentrePx[1] - 5 * unit} V ${labelCentrePx[1] + 5 * unit}`}
            strokeWidth={1 * unit}
          />
          {labelCornersPx.map((q, index) => {
            const diagonal = (q[0] - labelCentrePx[0]) * (q[1] - labelCentrePx[1]) > 0;
            return (
              <rect
                className={`${styles.handle} ${diagonal ? styles.labelCornerA : styles.labelCornerB}`}
                data-label-corner={index}
                height={9 * unit}
                key={index}
                strokeWidth={1.5 * unit}
                width={9 * unit}
                x={q[0] - 4.5 * unit}
                y={q[1] - 4.5 * unit}
                {...labelHandlers("labelScale")}
              />
            );
          })}
          <circle
            className={`${styles.handle} ${styles.labelRotate}`}
            cx={rotateHandlePx[0]}
            cy={rotateHandlePx[1]}
            r={5.5 * unit}
            strokeWidth={1.5 * unit}
            {...labelHandlers("labelRotate")}
          />
        </g>
      ) : null}
    </svg>
  );
}
