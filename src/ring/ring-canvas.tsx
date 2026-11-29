import * as React from "react";

import type { ToolcraftImageAsset } from "@/toolcraft/runtime";
import {
  useToolcraftDispatch,
  useToolcraftMediaPresentationUrls,
  useToolcraftProductSceneFrame,
  useToolcraftSelector,
} from "@/toolcraft/runtime/react";

import { Toaster } from "@/toolcraft/ui";

import { rememberPhoto } from "./photo-cache";
import { renderFileUrl } from "./render-client";
import { readFinalResults } from "./ring-export";
import { getBridge } from "./host";
import { useHostCommands } from "./host-commands";
import { usePhotoTransformBake } from "./photo-transform-bake";
import { useProjectSync } from "./project-sync";
import { isDuplicateShortcut, isTextEntryTarget } from "./compare-keys";
import { CompareLookBar } from "./compare-look-bar";
import { faceCameraRollDeg } from "./detected-fit";
import { checkMarks } from "./marks-check";
import { fingerImageFrame, type Vec2 } from "./pose";
import styles from "./ring-canvas.module.css";
import { RingGizmo } from "./ring-gizmo";
import { marksEmpty, marksPartial, visibleHandDots } from "./ring-hit-rules";
import { RingHits } from "./ring-hits";
import { drawRingLayer, getRingLayerRect } from "./ring-layer";
import {
  baseHoleClipPath,
  baseLayerScale,
  detailLayerPlan,
  intersect,
  rectContains,
  type PhotoRect,
} from "./ring-sharp";
import {
  addRingCommand,
  duplicateRingCommand,
  MAX_RINGS,
  newRingValues,
  readRings,
  removeRingCommand,
  selectRingCommand,
} from "./ring-list";
import { RingRenderer } from "./ring-renderer";
import {
  buildRingScene,
  buildRingScenes,
  defaultEdgeDistance,
  readAdjust,
  readMarksStore,
  readPhotoAsset,
  toFingerMarks,
  type RingSceneState,
  type StoredMarks,
} from "./ring-state";
import { RingStrip } from "./ring-strip";
import { RING_TARGETS } from "./ring-targets";
import { useDetectedHands } from "./use-detected-hands";

type HandleId = "base" | "joint" | "thumb" | "edgeA" | "edgeB";

/** Averaged frames for the still preview, and the wait after the last change. */
const REFINE_FRAMES = 8;
const REFINE_DELAY_MS = 180;
/** Extra wait between the refines of the inactive rings, so they do not all run in one frame. */
const INACTIVE_STAGGER_MS = 40;

/** Loads the photo for the renderer and reports the key that is ready. */
function usePhotoImage(photo: ToolcraftImageAsset | null): string | null {
  const assets = React.useMemo(() => (photo ? [photo] : []), [photo]);
  const url = useToolcraftMediaPresentationUrls(assets).get(photo?.id ?? "");
  const resourceRef = photo?.resourceRef ?? null;
  const [readyKey, setReadyKey] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!url || !resourceRef) return;
    let cancelled = false;
    const image = new Image();
    image.decoding = "async";
    image.src = url;
    void image
      .decode()
      .then(() => RingRenderer.get().load())
      .then(() => {
        if (cancelled) return;
        rememberPhoto(resourceRef, image);
        RingRenderer.get().setPhoto(resourceRef, image);
        setReadyKey(resourceRef);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [resourceRef, url]);

  return readyKey !== null && readyKey === resourceRef ? readyKey : null;
}

/** Inputs of one ring layer as text: a redraw runs only when this text changes. */
function layerSignature(scene: RingSceneState, extra: readonly unknown[]): string {
  return JSON.stringify([scene.adjust, scene.marks, scene.look, scene.camera, scene.photo.resourceRef, ...extra]);
}

/** Wait after the last zoom, pan or window change before the ring layers draw again. */
const VIEW_SETTLE_MS = 160;

/**
 * Zoom (1 = 100 %) and a key of the view that change only when the zoom, the
 * pan and the window size stay the same for VIEW_SETTLE_MS. During a pinch,
 * a wheel zoom or a pan the layers only follow the CSS transform.
 */
function useSettledView(): Readonly<{ zoom: number; key: string }> {
  const live = useToolcraftSelector(
    (state) => `${state.canvas.zoom}|${state.canvas.offset.x}|${state.canvas.offset.y}`,
  );
  const [windowKey, setWindowKey] = React.useState(() => `${window.innerWidth}x${window.innerHeight}`);
  React.useEffect(() => {
    const onResize = () => setWindowKey(`${window.innerWidth}x${window.innerHeight}`);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const liveKey = `${live}|${windowKey}|${window.devicePixelRatio || 1}`;
  const [settled, setSettled] = React.useState(liveKey);
  React.useEffect(() => {
    if (liveKey === settled) return;
    const timer = window.setTimeout(() => setSettled(liveKey), VIEW_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [liveKey, settled]);
  return React.useMemo(() => ({ key: settled, zoom: Number(settled.split("|")[0]) / 100 }), [settled]);
}

/** Photo region inside the canvas viewport, photo px, measured from the ring layers box. */
function visiblePhotoRegion(canvas: HTMLCanvasElement, photoWidth: number): PhotoRect | null {
  const frameBox = canvas.parentElement?.getBoundingClientRect();
  const viewport = canvas.closest<HTMLElement>('[data-slot="toolcraft-runtime-canvas"]')?.getBoundingClientRect();
  if (!frameBox || !viewport || frameBox.width <= 0 || photoWidth <= 0) return null;
  const left = Math.max(viewport.left, 0);
  const top = Math.max(viewport.top, 0);
  const right = Math.min(viewport.right, window.innerWidth);
  const bottom = Math.min(viewport.bottom, window.innerHeight);
  if (right <= left || bottom <= top) return null;
  const photoPerCss = photoWidth / frameBox.width;
  return {
    height: (bottom - top) * photoPerCss,
    width: (right - left) * photoPerCss,
    x: (left - frameBox.left) * photoPerCss,
    y: (top - frameBox.top) * photoPerCss,
  };
}

function placeLayer(canvas: HTMLCanvasElement, rect: PhotoRect, world: number): void {
  canvas.style.display = "block";
  canvas.style.left = `${rect.x * world}px`;
  canvas.style.top = `${rect.y * world}px`;
  canvas.style.width = `${rect.width * world}px`;
  canvas.style.height = `${rect.height * world}px`;
}

function hideLayer(canvas: HTMLCanvasElement | null, free = false): void {
  if (!canvas) return;
  canvas.style.display = "none";
  if (free && canvas.width > 1) {
    // A hidden detail layer gives its memory back.
    canvas.width = 1;
    canvas.height = 1;
  }
}

/** Cuts the detail region out of the base layer (or removes the cut). */
function setBaseHole(base: HTMLCanvasElement, hole: PhotoRect | null): void {
  const values = base.dataset.ringRect?.split(",").map(Number);
  const rect = values && values.length === 4 && values.every(Number.isFinite)
    ? { height: values[3], width: values[2], x: values[0], y: values[1] }
    : null;
  const clip = rect ? baseHoleClipPath(rect, hole) : "none";
  if (base.style.clipPath !== clip) base.style.clipPath = clip === "none" ? "" : clip;
}

/**
 * One ring layer. The active ring draws one fast frame during a drag, then the
 * averaged frames when it stays still. An inactive ring draws the averaged
 * frames only, and again only when its inputs change (shared look values, zoom).
 * A zoom or pan redraws only after the view settles (no work during the gesture).
 * When the base layer cannot hold the device pixels of a zoomed view, a detail
 * layer above it draws the visible part of the ring at full device resolution.
 */
function RingLayerCanvas({
  active,
  environmentTick,
  id,
  order,
  ready,
  scene,
  worldPerPhotoPx,
}: {
  active: boolean;
  environmentTick: number;
  id: string;
  /** Place among the inactive rings: their refines run one after the other. */
  order: number;
  ready: boolean;
  scene: RingSceneState;
  worldPerPhotoPx: number;
}): React.JSX.Element {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const detailRef = React.useRef<HTMLCanvasElement | null>(null);
  const view = useSettledView();
  const zoom = view.zoom;
  /** Inputs without the view: a change here is an edit (fast frame first). */
  const inputs = layerSignature(scene, [ready, environmentTick, worldPerPhotoPx]);
  const signature = `${inputs}|${zoom}`;
  const latest = React.useRef({ scene, worldPerPhotoPx, zoom });
  latest.current = { scene, worldPerPhotoPx, zoom };
  /** Signature and frame count of the last finished draw. */
  const drawnRef = React.useRef("");
  const inputsRef = React.useRef("");
  /** Inputs, region and scale of the detail layer on screen. */
  const detailDrawnRef = React.useRef("");

  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { scene: current } = latest.current;
    if (!ready || !current.marks || !current.pose) {
      canvas.style.display = "none";
      drawnRef.current = "";
      inputsRef.current = "";
      return;
    }
    let refineTimer = 0;
    let frameId = 0;
    const draw = (frames: number) => {
      const { scene: now, worldPerPhotoPx: world, zoom: z } = latest.current;
      const { adjust, camera, look, marks, pose } = now;
      if (!marks || !pose) return;
      const params = { adjust, cacheId: id, camera, look, marks, photoRef: now.photo.resourceRef, pose };
      // Device pixels for each photo pixel at the current zoom, with a cap on the layer edge.
      const wanted = Math.max(1, world * z * (window.devicePixelRatio || 1));
      const pixelScale = baseLayerScale(getRingLayerRect(params), wanted);
      const started = performance.now();
      const rect = drawRingLayer(canvas, params, pixelScale, 2, frames);
      if (!rect) {
        canvas.style.display = "none";
        drawnRef.current = "";
        return;
      }
      placeLayer(canvas, rect, world);
      canvas.dataset.ringLayerScale = pixelScale.toFixed(3);
      canvas.dataset.ringWantedScale = wanted.toFixed(3);
      canvas.dataset.ringPxPerMm = pose.pxPerMm.toFixed(4);
      canvas.dataset.ringRect = [rect.x, rect.y, rect.width, rect.height].join(",");
      canvas.dataset.ringFrames = String(frames);
      canvas.dataset.ringDrawMs = (performance.now() - started).toFixed(0);
      canvas.dataset.ringDraws = String(Number(canvas.dataset.ringDraws ?? "0") + 1);
      drawnRef.current = `${signature}|${frames}`;
    };
    const refine = (delay: number) => {
      refineTimer = window.setTimeout(() => {
        frameId = requestAnimationFrame(() => draw(REFINE_FRAMES));
      }, delay);
    };
    const edited = inputsRef.current !== inputs;
    inputsRef.current = inputs;
    if (drawnRef.current === `${signature}|${REFINE_FRAMES}`) {
      // Already drawn clean with these inputs (for example a ring that just became active).
    } else if (active && edited) {
      // One fast frame while the user drags, then averaged frames when the ring stays still.
      frameId = requestAnimationFrame(() => {
        draw(1);
        refine(REFINE_DELAY_MS);
      });
    } else {
      // A settled zoom keeps the old pixels (CSS scaled) until the clean frames are ready.
      refine((edited ? REFINE_DELAY_MS : 0) + order * INACTIVE_STAGGER_MS);
    }
    return () => {
      cancelAnimationFrame(frameId);
      window.clearTimeout(refineTimer);
    };
  }, [active, id, inputs, order, ready, signature]);

  // Detail layer: after the base layer, for the visible part of a zoomed ring.
  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const detail = detailRef.current;
    if (!canvas || !detail) return;
    if (!ready) {
      hideLayer(detail, true);
      setBaseHole(canvas, null);
      detailDrawnRef.current = "";
      return;
    }
    const hide = (free: boolean) => {
      hideLayer(detail, free);
      setBaseHole(canvas, null);
      if (free) detailDrawnRef.current = "";
    };
    const show = (region: PhotoRect, world: number) => {
      placeLayer(detail, region, world);
      setBaseHole(canvas, region);
    };
    // Stale pixels must not cover a newer base layer; a pure view change keeps them (CSS scaled).
    if (!detailDrawnRef.current.startsWith(`${inputs}#`)) hide(false);
    let timer = 0;
    let frameId = 0;
    const run = () => {
      const { scene: now, worldPerPhotoPx: world, zoom: z } = latest.current;
      const { adjust, camera, look, marks, pose } = now;
      if (!marks || !pose) {
        hide(true);
        return;
      }
      const params = { adjust, cacheId: id, camera, look, marks, photoRef: now.photo.resourceRef, pose };
      const rect = getRingLayerRect(params);
      const wanted = Math.max(1, world * z * (window.devicePixelRatio || 1));
      const visible = visiblePhotoRegion(canvas, camera.width);
      const plan = visible ? detailLayerPlan(rect, visible, wanted, baseLayerScale(rect, wanted)) : null;
      if (!plan || !visible) {
        hide(true);
        return;
      }
      const drawn = detailDrawnRef.current;
      const [drawnInputs, drawnRegion, drawnScale] = drawn.split("#");
      if (drawnInputs === inputs && drawnRegion && Number(drawnScale) === plan.pixelScale) {
        const [x, y, w, h] = drawnRegion.split(",").map(Number);
        const seen = intersect(rect, visible);
        const old = { height: h, width: w, x, y };
        if (seen && rectContains(old, seen)) {
          show(old, world);
          return;
        }
      }
      const started = performance.now();
      const done = drawRingLayer(detail, params, plan.pixelScale, 1, REFINE_FRAMES, plan.region);
      if (!done) {
        hide(true);
        return;
      }
      show(done, world);
      const { region } = plan;
      detail.dataset.ringRect = [region.x, region.y, region.width, region.height].join(",");
      detail.dataset.ringLayerScale = plan.pixelScale.toFixed(3);
      detail.dataset.ringDrawMs = (performance.now() - started).toFixed(0);
      detail.dataset.ringDraws = String(Number(detail.dataset.ringDraws ?? "0") + 1);
      detailDrawnRef.current = `${inputs}#${[region.x, region.y, region.width, region.height].join(",")}#${plan.pixelScale}`;
    };
    // After the base refine of this ring (its delay plus one frame).
    timer = window.setTimeout(() => {
      frameId = requestAnimationFrame(run);
    }, REFINE_DELAY_MS + 40 + order * INACTIVE_STAGGER_MS);
    return () => {
      cancelAnimationFrame(frameId);
      window.clearTimeout(timer);
    };
  }, [id, inputs, order, ready, view.key]);

  return (
    <>
      <canvas
        className={styles.layer}
        data-ring-active={active ? "true" : "false"}
        data-ring-id={id}
        data-ring-layer=""
        data-toolcraft-product-output=""
        ref={canvasRef}
      />
      <canvas className={styles.layer} data-ring-detail={id} ref={detailRef} style={{ display: "none" }} />
    </>
  );
}

function MarksOverlay({
  onDragChange,
  scene,
  worldPerPhotoPx,
}: {
  onDragChange: (dragging: boolean) => void;
  scene: RingSceneState;
  worldPerPhotoPx: number;
}): React.JSX.Element {
  const dispatch = useToolcraftDispatch();
  const zoom = useToolcraftSelector((state) => state.canvas.zoom / 100);
  const marksStore = useToolcraftSelector((state) => readMarksStore(state.values));
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const dragRef = React.useRef<{ gesture: string; id: HandleId; pointerId: number } | null>(null);
  const { adjust, camera, photo, stored } = scene;
  // Photo pixels for one screen pixel: handles keep their size on screen.
  const unit = 1 / Math.max(1e-6, worldPerPhotoPx * zoom);

  const toPhoto = React.useCallback((event: React.PointerEvent): Vec2 | null => {
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return null;
    const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return [local.x, local.y];
  }, []);

  const writeMarks = React.useCallback(
    (next: StoredMarks, gesture: string, label: string) => {
      dispatch({
        history: "merge",
        historyGroup: gesture,
        label,
        target: RING_TARGETS.marks,
        type: "controls.setValue",
        value: { ...marksStore, [photo.fileName]: next },
      });
    },
    [dispatch, marksStore, photo.fileName],
  );

  const axisPoint = React.useMemo((): Vec2 | null => {
    if (!stored.base || !stored.joint) return null;
    return [
      stored.base[0] + (stored.joint[0] - stored.base[0]) * adjust.station,
      stored.base[1] + (stored.joint[1] - stored.base[1]) * adjust.station,
    ];
  }, [adjust.station, stored.base, stored.joint]);

  const applyDrag = (id: HandleId, p: Vec2, gesture: string): void => {
    if (id === "base" || id === "joint" || id === "thumb") {
      writeMarks({ ...stored, [id]: p }, gesture, "Move mark");
      return;
    }
    if (!stored.base || !stored.joint || !axisPoint) return;
    const { normal } = fingerImageFrame({ base: stored.base, joint: stored.joint });
    const signed = (p[0] - axisPoint[0]) * normal[0] + (p[1] - axisPoint[1]) * normal[1];
    const fallback = defaultEdgeDistance(stored.base, stored.joint);
    const value = Math.max(2, id === "edgeA" ? signed : -signed);
    writeMarks(
      {
        ...stored,
        edgeA: id === "edgeA" ? value : (stored.edgeA ?? fallback),
        edgeB: id === "edgeB" ? value : (stored.edgeB ?? fallback),
      },
      gesture,
      "Set finger width",
    );
  };

  const startDrag = (id: HandleId, event: React.PointerEvent<SVGElement>): void => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that is not active (for example a scripted one) cannot be captured.
    }
    dragRef.current = { gesture: `ring-mark-${id}-${Date.now()}`, id, pointerId: event.pointerId };
    onDragChange(true);
  };
  const moveDrag = (id: HandleId, event: React.PointerEvent<SVGElement>): void => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId || drag.id !== id) return;
    const p = toPhoto(event);
    if (p) applyDrag(id, p, drag.gesture);
  };
  const endDrag = (event: React.PointerEvent<SVGElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      onDragChange(false);
    }
  };

  // Marking mode: the next missing mark takes the next click on the photo.
  const nextMark: "base" | "joint" | "thumb" | null = !stored.base
    ? "base"
    : !stored.joint
      ? "joint"
      : !stored.thumb
        ? "thumb"
        : null;
  const placeMark = (event: React.PointerEvent<SVGElement>) => {
    if (event.button !== 0 || !nextMark) return;
    const p = toPhoto(event);
    if (!p) return;
    event.stopPropagation();
    writeMarks({ ...stored, [nextMark]: p }, `ring-place-${nextMark}-${Date.now()}`, "Place mark");
  };

  let edges: { a: Vec2; b: Vec2 } | null = null;
  if (stored.base && stored.joint && axisPoint) {
    const { normal } = fingerImageFrame({ base: stored.base, joint: stored.joint });
    const fallback = defaultEdgeDistance(stored.base, stored.joint);
    const a = stored.edgeA ?? fallback;
    const b = stored.edgeB ?? fallback;
    edges = {
      a: [axisPoint[0] + normal[0] * a, axisPoint[1] + normal[1] * a],
      b: [axisPoint[0] - normal[0] * b, axisPoint[1] - normal[1] * b],
    };
  }
  // Quiet check: a suspicious line or mark turns amber and explains itself on hover.
  const warnings = checkMarks({ ...stored, station: adjust.station });
  const warnList = Object.keys(warnings).sort().join(" ");
  const segments: { from: Vec2; to: Vec2; warning?: string; id: string }[] = [];
  if (stored.base && stored.joint) segments.push({ from: stored.base, id: "axis", to: stored.joint, warning: warnings.axis });
  if (edges) segments.push({ from: edges.a, id: "width", to: edges.b, warning: warnings.edges });
  const handleClass = (warning: string | undefined) =>
    warning ? `${styles.handle} ${styles.handleWarn}` : styles.handle;

  return (
    <svg
      className={styles.overlay}
      data-ring-marks={nextMark ?? "complete"}
      data-ring-marks-warn={warnList || undefined}
      ref={svgRef}
      viewBox={`0 0 ${camera.width} ${camera.height}`}
    >
      {nextMark ? (
        <rect
          className={styles.capture}
          data-ring-capture={nextMark}
          data-toolcraft-canvas-handle=""
          height={camera.height}
          onPointerDown={placeMark}
          width={camera.width}
          x={0}
          y={0}
        />
      ) : null}
      {segments.map(({ from, id, to, warning }) => (
        <g key={id}>
          <line className={styles.halo} strokeWidth={3.5 * unit} x1={from[0]} x2={to[0]} y1={from[1]} y2={to[1]} />
          <line
            className={warning ? `${styles.line} ${styles.lineWarn}` : styles.line}
            data-ring-warn={warning ? id : undefined}
            onPointerDown={warning && nextMark ? placeMark : undefined}
            strokeWidth={1.5 * unit}
            x1={from[0]}
            x2={to[0]}
            y1={from[1]}
            y2={to[1]}
          >
            {warning ? <title>{warning}</title> : null}
          </line>
        </g>
      ))}
      {edges
        ? (["edgeA", "edgeB"] as const).map((id) => {
            const p = id === "edgeA" ? edges.a : edges.b;
            return (
              <rect
                className={handleClass(warnings.edges)}
                height={10 * unit}
                key={id}
                strokeWidth={1.5 * unit}
                width={10 * unit}
                x={p[0] - 5 * unit}
                y={p[1] - 5 * unit}
                data-ring-handle={id}
                data-toolcraft-canvas-handle=""
                onPointerCancel={endDrag}
                onPointerDown={(event) => startDrag(id, event)}
                onPointerMove={(event) => moveDrag(id, event)}
                onPointerUp={endDrag}
              >
                {warnings.edges ? <title>{warnings.edges}</title> : null}
              </rect>
            );
          })
        : null}
      {(["base", "joint"] as const).map((id) => {
        const p = stored[id];
        return p ? (
          <circle
            className={styles.handle}
            cx={p[0]}
            cy={p[1]}
            key={id}
            r={(id === "base" ? 7 : 5.5) * unit}
            strokeWidth={1.5 * unit}
            data-ring-handle={id}
            data-toolcraft-canvas-handle=""
            onPointerCancel={endDrag}
            onPointerDown={(event) => startDrag(id, event)}
            onPointerMove={(event) => moveDrag(id, event)}
            onPointerUp={endDrag}
          />
        ) : null;
      })}
      {stored.thumb ? (
        <path
          className={`${handleClass(warnings.thumb)} ${warnings.thumb ? styles.thumbWarn : styles.thumb}`}
          d={`M ${stored.thumb[0]} ${stored.thumb[1] - 8 * unit} l ${8 * unit} ${8 * unit} l ${-8 * unit} ${8 * unit} l ${-8 * unit} ${-8 * unit} Z`}
          data-ring-handle="thumb"
          data-toolcraft-canvas-handle=""
          onPointerCancel={endDrag}
          onPointerDown={(event) => startDrag("thumb", event)}
          onPointerMove={(event) => moveDrag("thumb", event)}
          onPointerUp={endDrag}
          strokeWidth={1.5 * unit}
        >
          {warnings.thumb ? <title>{warnings.thumb}</title> : null}
        </path>
      ) : null}
    </svg>
  );
}

/** Product canvas: the ring layers over the runtime photo, plus the finger marks. */
export function RingCanvas(): React.JSX.Element | null {
  useHostCommands();
  useProjectSync();
  const frame = useToolcraftProductSceneFrame();
  const photo = useToolcraftSelector(readPhotoAsset);
  const values = useToolcraftSelector((state) => state.values);
  const showMarks = values[RING_TARGETS.showMarks] !== false;
  const readyKey = usePhotoImage(photo);
  const scene = React.useMemo(
    () => (photo ? buildRingScene(photo, values) : null),
    [photo, values],
  );
  const scenes = React.useMemo(() => (photo ? buildRingScenes(photo, values) : []), [photo, values]);
  const activeId = scenes.find((entry) => entry.active)?.id ?? scenes[0]?.id ?? "r1";

  // The studio file or a screen texture arrived: every ring layer draws again.
  const [environmentTick, setEnvironmentTick] = React.useState(0);
  React.useEffect(() => {
    const renderer = RingRenderer.get();
    renderer.onEnvironmentChange = () => setEnvironmentTick((tick) => tick + 1);
    return () => {
      renderer.onEnvironmentChange = null;
    };
  }, []);

  // A removed ring frees its cached environment and holdout.
  const ringIdsKey = scenes.map((entry) => entry.id).join(",");
  const knownIdsRef = React.useRef<readonly string[]>([]);
  React.useEffect(() => {
    const ids = ringIdsKey ? ringIdsKey.split(",") : [];
    for (const id of knownIdsRef.current) if (!ids.includes(id)) RingRenderer.get().forgetRing(id);
    knownIdsRef.current = ids;
  }, [ringIdsKey]);

  // Fit view: a newly loaded photo is shown whole, beside the controls panel.
  const dispatch = useToolcraftDispatch();
  const fittedRef = React.useRef<string | null>(null);
  const photoWidth = photo?.sourceSize.width ?? 0;
  const photoHeight = photo?.sourceSize.height ?? 0;
  React.useEffect(() => {
    if (!readyKey || fittedRef.current === readyKey || !photoWidth || !photoHeight) return;
    fittedRef.current = readyKey;
    const panel = 380;
    const freeWidth = Math.max(320, window.innerWidth - panel - 48);
    const freeHeight = Math.max(240, window.innerHeight - 140);
    const zoom = Math.floor(
      Math.min(100, Math.max(25, Math.min(freeWidth / photoWidth, freeHeight / photoHeight) * 100)),
    );
    dispatch({ offset: { x: -panel / 2, y: -10 }, type: "canvas.setViewport", zoom });
  }, [dispatch, photoHeight, photoWidth, readyKey]);

  // The photo buttons 90, Flip H and Flip V: the runtime only turns the photo
  // on screen. Bake the turn or flip into a new photo file and move the marks.
  usePhotoTransformBake(photo, values);

  // Detected hands of this photo (memory only) and the dots of the hands without a ring.
  const hands = useDetectedHands(readyKey, photoWidth, photoHeight);
  const ringMarks = React.useMemo(() => scenes.map((entry) => entry.stored), [scenes]);
  const dots = React.useMemo(() => visibleHandDots(hands, ringMarks), [hands, ringMarks]);

  // One drag signal for the gizmo and the marks: no ring swap and no dots during a drag.
  const [dragging, setDragging] = React.useState(false);
  const draggingRef = React.useRef(false);
  const onDragChange = React.useCallback((on: boolean) => {
    draggingRef.current = on;
    setDragging(on);
  }, []);
  // A lost pointer capture must not leave the drag flag on (it blocks every ring action).
  React.useEffect(() => {
    const clear = () => {
      if (draggingRef.current) onDragChange(false);
    };
    window.addEventListener("pointerup", clear);
    window.addEventListener("pointercancel", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("pointerup", clear);
      window.removeEventListener("pointercancel", clear);
      window.removeEventListener("blur", clear);
    };
  }, [onDragChange]);
  // The ring that the user chose on the canvas: its gizmo starts selected.
  const [chosenId, setChosenId] = React.useState<string | null>(null);
  // Counts ring choices, so a chip press on the ring that is already active selects its gizmo too.
  const [chooseTick, setChooseTick] = React.useState(0);
  const latestValues = React.useRef(values);
  latestValues.current = values;
  const photoName = photo?.fileName ?? "";

  // A new ring is not in the final render: show the live rings first, so the ring command is the last undo step.
  const showLive = React.useCallback(() => {
    if (latestValues.current[RING_TARGETS.showFinal] === false) return;
    dispatch({ target: RING_TARGETS.showFinal, type: "controls.setValue", value: false });
  }, [dispatch]);
  const selectRing = React.useCallback(
    (id: string) => {
      if (draggingRef.current || !photoName) return;
      setChosenId(id);
      setChooseTick((tick) => tick + 1);
      const command = selectRingCommand(latestValues.current, photoName, id);
      if (command) dispatch(command);
    },
    [dispatch, photoName],
  );
  const addRing = React.useCallback(
    (marks?: StoredMarks, startRollDeg?: number) => {
      if (draggingRef.current || !photoName) return;
      const overrides = startRollDeg === undefined ? {} : { [RING_TARGETS.roll]: startRollDeg };
      const command = addRingCommand(latestValues.current, photoName, marks, overrides);
      if (!command) return;
      setChosenId(null);
      showLive();
      dispatch(command);
    },
    [dispatch, photoName, showLive],
  );
  // Cmd+D and Edit > Duplicate Ring: copy the active ring beside it. The copy is active with its gizmo selected.
  // Nothing happens, quietly, at the limit, without complete marks, during a drag or in a text field.
  const duplicateActive = React.useCallback(() => {
    if (draggingRef.current || !photoName || !photoWidth || !photoHeight) return;
    if (isTextEntryTarget(document.activeElement as HTMLElement | null)) return;
    const command = duplicateRingCommand(latestValues.current, photoName, { height: photoHeight, width: photoWidth });
    if (!command || command.type !== "controls.apply") return;
    const doc = command.values?.[RING_TARGETS.rings] as { active?: unknown } | undefined;
    const copyId = typeof doc?.active === "string" ? doc.active : null;
    setChosenId(copyId);
    setChooseTick((tick) => tick + 1);
    showLive();
    dispatch(command);
  }, [dispatch, photoHeight, photoName, photoWidth, showLive]);
  const duplicateRef = React.useRef(duplicateActive);
  duplicateRef.current = duplicateActive;
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const focus = (document.activeElement ?? event.target) as HTMLElement | null;
      // A held key still blocks the menu item, so it does not repeat the copy.
      const key = {
        altKey: event.altKey,
        code: event.code,
        ctrlKey: event.ctrlKey,
        key: event.key,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
      };
      if (!isDuplicateShortcut(key, focus)) return;
      event.preventDefault();
      if (event.repeat) return;
      keyDuplicateAt = Date.now();
      duplicateRef.current();
    };
    // The page handled the key: a menu command that follows the same press must not make a second copy.
    let keyDuplicateAt = 0;
    window.addEventListener("keydown", onKeyDown);
    const stopMenu = getBridge()?.onCommand?.((command) => {
      if (command.type === "duplicate-ring" && Date.now() - keyDuplicateAt > 400) duplicateRef.current();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stopMenu?.();
    };
  }, []);
  const removeActive = React.useCallback(() => {
    if (draggingRef.current || !photoName) return;
    const current = latestValues.current;
    const command = removeRingCommand(current, photoName, readRings(current, photoName).active);
    if (!command) return;
    // The neighbour that becomes active starts not selected: a second Delete does not remove it too.
    setChosenId(null);
    dispatch(command);
  }, [dispatch, photoName]);
  const placeDetected = React.useCallback(
    (marks: StoredMarks) => {
      if (draggingRef.current || !photoName || !photo) return;
      const current = latestValues.current;
      const doc = readRings(current, photoName);
      const active = doc.rings.find((ring) => ring.id === doc.active);
      const fillActive = active !== undefined && marksEmpty(active.marks);
      // A detected ring starts with its screen facing the camera (detected-fit.ts).
      const startValues = fillActive ? current : { ...current, ...newRingValues(current) };
      const finger = toFingerMarks(marks, startValues[RING_TARGETS.flipToggle] === true);
      const camera = buildRingScene(photo, startValues).camera;
      const roll = finger ? faceCameraRollDeg(finger, readAdjust(startValues), camera) : 0;
      if (fillActive) {
        // The same marks write as the marking flow, in one step, with the start roll.
        showLive();
        dispatch({
          history: "record",
          historyGroup: `ring-place-detected-${Date.now()}`,
          label: "Place marks",
          type: "controls.apply",
          values: { [RING_TARGETS.marks]: { ...readMarksStore(current), [photoName]: marks }, [RING_TARGETS.roll]: roll },
        });
        return;
      }
      addRing(marks, roll);
    },
    [addRing, dispatch, photo, photoName, showLive],
  );

  const finalResult = photo ? readFinalResults(values)[photo.fileName] : undefined;
  const showFinal = values[RING_TARGETS.showFinal] !== false && finalResult !== undefined;
  const [brokenFinal, setBrokenFinal] = React.useState<string | null>(null);
  // Before / after compare: view state only. It never writes a value, so no autosave runs.
  const [comparing, setComparing] = React.useState(false);

  if (frame.kind !== "ready" || !scene) return <Toaster position="bottom-left" />;
  const finalVisible = showFinal && brokenFinal !== finalResult.finalPath;
  const worldPerPhotoPx = frame.rect.width / scene.camera.width;
  const anyPose = scene.pose !== null || scenes.some((entry) => entry.pose !== null);
  const canCompare = finalVisible || (readyKey !== null && anyPose);
  const compareOn = comparing && canCompare;
  let inactiveOrder = 0;

  return (
    <div className={styles.root} data-ring-canvas="" data-ring-compare={compareOn ? "on" : "off"}>
      <Toaster position="bottom-left" />
      <CompareLookBar
        canCompare={canCompare}
        comparing={compareOn}
        onCompareChange={setComparing}
        photoName={scene.photo.fileName}
      >
        <RingStrip
          activeId={activeId}
          canAdd={scenes.length < MAX_RINGS}
          onAdd={() => addRing()}
          onSelect={selectRing}
          ringIds={scenes.map((entry) => entry.id)}
        />
      </CompareLookBar>
      {/* Compare hides the ring layers but keeps them mounted: no redraw and no lost selection on release. */}
      <div className={compareOn ? `${styles.ringLayers} ${styles.ringLayersHidden}` : styles.ringLayers}>
        {finalVisible ? (
          <img
            alt=""
            className={styles.final}
            data-ring-final={finalResult.finalPath}
            data-toolcraft-product-output=""
            draggable={false}
            onError={() => setBrokenFinal(finalResult.finalPath)}
            src={renderFileUrl(finalResult.finalPath)}
          />
        ) : (
          scenes.map((entry) => (
            <RingLayerCanvas
              active={entry.active}
              environmentTick={environmentTick}
              id={entry.id}
              key={entry.id}
              order={entry.active ? 0 : inactiveOrder++}
              ready={readyKey !== null}
              scene={entry.active ? scene : entry}
              worldPerPhotoPx={worldPerPhotoPx}
            />
          ))
        )}
        {/* Missing marks always show the overlay, or a new photo could not be marked. */}
        {showMarks || !scene.marks ? (
          <MarksOverlay onDragChange={onDragChange} scene={scene} worldPerPhotoPx={worldPerPhotoPx} />
        ) : null}
        {/* Above the marks capture (a dot click must not place a mark), below the active gizmo.
            Dots hide while the user places the marks by hand, so a click there places the next mark. */}
        {readyKey !== null ? (
          <RingHits
            camera={scene.camera}
            dots={dragging || marksPartial(scene.stored) ? [] : dots}
            onDot={placeDetected}
            onSelect={selectRing}
            rings={scenes}
            worldPerPhotoPx={worldPerPhotoPx}
          />
        ) : null}
        {readyKey !== null ? (
          <RingGizmo
            key={activeId}
            onDelete={scenes.length > 1 ? removeActive : undefined}
            onDragChange={onDragChange}
            scene={scene}
            chooseTick={chooseTick}
            startSelected={chosenId === activeId}
            worldPerPhotoPx={worldPerPhotoPx}
          />
        ) : null}
      </div>
    </div>
  );
}
