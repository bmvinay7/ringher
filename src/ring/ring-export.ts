import type { ToolcraftProductExportRenderer } from "@/toolcraft/runtime";
import type { ToolcraftPanelActionHandler } from "@/toolcraft/runtime/react";

import { recallPhoto, rememberPhoto } from "./photo-cache";
import { RING_HOLE_CENTRE_MM, RING_INNER_DIAMETER_MM } from "./pose";
import { drawRingLayer } from "./ring-layer";
import { estimateLightFromPhoto } from "./ring-auto-light";
import { buildLookDocument } from "./ring-look";
import { RingRenderer } from "./ring-renderer";
import { loadScreenImage } from "./screen-source";
import { customScreenId, screenPoseDocument } from "./screen-ui";
import { readRings, valuesForRing } from "./ring-list";
import {
  buildRingScenes,
  readMarksStore,
  readPhotoAsset,
  readRingScene,
  type RingReadonlyState,
  type RingSceneEntry,
  type RingSceneState,
} from "./ring-state";
import { currentProjectId, flushProjectSave, getBridge } from "./host";
import {
  openRenderFolder,
  readRenderJob,
  renderFileUrl,
  startRenderJob,
  type FinalRenderResult,
} from "./render-client";
import { RING_ACTIONS, RING_TARGETS } from "./ring-targets";
import { toast } from "@/toolcraft/ui";

/** Offscreen supersampling of the ring for every export. */
const EXPORT_SUPERSAMPLE = 4;
/** Averaged sub-pixel frames for exports. */
const EXPORT_FRAMES = 8;

let exportLayer: OffscreenCanvas | null = null;

function baseName(fileName: string): string {
  return fileName.replace(/\.[^.]+$/u, "").replace(/[^a-zA-Z0-9._-]+/gu, "-") || "photo";
}

async function preparePhoto(
  scene: RingSceneState,
  resolve: ((ref: string, options: { signal: AbortSignal }) => Promise<Uint8Array | null>) | null,
  signal: AbortSignal,
): Promise<HTMLImageElement | ImageBitmap | null> {
  const renderer = RingRenderer.get();
  await renderer.load();
  const { resourceRef, mimeType } = scene.photo;
  let image = recallPhoto(resourceRef);
  if (!image && resolve) {
    const bytes = await resolve(resourceRef, { signal });
    if (bytes) {
      image = await createImageBitmap(new Blob([bytes.slice().buffer], { type: mimeType }));
      rememberPhoto(resourceRef, image);
    }
  }
  if (image) renderer.setPhoto(resourceRef, image);
  return image;
}

/**
 * Draws the ring layer into a 2D context whose units are photo pixels times
 * `unitScale`. `pixelScale` is output pixels for each photo pixel.
 */
function drawRing(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  scene: RingSceneState,
  pixelScale: number,
  originX: number,
  originY: number,
  unitScale: number,
  cacheId?: string,
): void {
  if (!scene.marks || !scene.pose) return;
  exportLayer ??= new OffscreenCanvas(4, 4);
  const rect = drawRingLayer(
    exportLayer,
    {
      adjust: scene.adjust,
      cacheId,
      camera: scene.camera,
      look: scene.look,
      marks: scene.marks,
      photoRef: scene.photo.resourceRef,
      pose: scene.pose,
    },
    pixelScale,
    EXPORT_SUPERSAMPLE,
    EXPORT_FRAMES,
  );
  if (!rect) return;
  context.save();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    exportLayer,
    originX + rect.x * unitScale,
    originY + rect.y * unitScale,
    rect.width * unitScale,
    rect.height * unitScale,
  );
  context.restore();
}

/**
 * Runtime image export (Export PNG / JPG at 2K, 4K, 8K). The runtime draws the
 * background and the photo, then this draws the ring at the output resolution.
 */
export const ringExportRenderer: ToolcraftProductExportRenderer = {
  baseFileName: "ringher-fit",
  renderFrame: async ({ context, pixelRatio, signal, state }) => {
    const scenes = readPosedScenes(state);
    if (scenes.length === 0) return;
    const image = await preparePhoto(scenes[0], null, signal);
    signal.throwIfAborted();
    if (!image) return;
    for (const scene of scenes) {
      const worldPerPhotoPx = scene.rect.width / scene.camera.width;
      drawRing(context, scene, pixelRatio * worldPerPhotoPx, scene.rect.x, scene.rect.y, worldPerPhotoPx, scene.id);
    }
  },
};

/** Every ring of the photo with complete marks, in list order. */
function readPosedScenes(state: RingReadonlyState): readonly RingSceneEntry[] {
  const photo = readPhotoAsset(state);
  return photo ? buildRingScenes(photo, state.values).filter((scene) => scene.pose !== null) : [];
}

/** One pose document for each ring with complete marks, in list order. Each uses the values of its own ring. */
export function buildRingPoseDocuments(
  scenes: readonly RingSceneEntry[],
  values: Readonly<Record<string, unknown>>,
): NonNullable<ReturnType<typeof buildPoseDocument>>[] {
  const photoName = scenes[0]?.photo.fileName;
  if (photoName === undefined) return [];
  const doc = readRings(values, photoName);
  return scenes.flatMap((scene) => {
    const pose = buildPoseDocument(scene, scene.active ? values : valuesForRing(values, doc, scene.id));
    return pose ? [pose] : [];
  });
}

/** Pose file in the shape of the batch pose_hand.json files, plus the app state. */
export function buildPoseDocument(scene: RingSceneState, values: Readonly<Record<string, unknown>>) {
  const { adjust, camera, look, marks, pose, stored } = scene;
  if (!pose || !marks) return null;
  return {
    res: [camera.width, camera.height],
    cam_fov_deg_vertical: pose.fovVerticalDeg,
    ring_cad_to_camera_matrix_colmajor: [...pose.matrix],
    ring_frame_facts_mm: {
      hole_axis: "X",
      hole_centre: [...RING_HOLE_CENTRE_MM],
      screen_faces: "+Z",
      toggle_side: "-Y",
      inner_radius_approx: RING_INNER_DIAMETER_MM / 2,
    },
    solve: {
      focal_mm_ff: camera.focalMmFf,
      station_s: adjust.station,
      inner_over_finger: adjust.sizeFactor,
      ring_size_us: pose.ringSizeUs,
      ring_inner_diameter_mm: pose.innerDiameterMm,
      ring_shift_mm: pose.ringShiftMm,
      pitch_deg: adjust.tiltDeg,
      roll_deg: adjust.rollDeg,
      twist_deg: adjust.twistDeg,
      along_mm: adjust.alongMm,
      across_mm: adjust.acrossMm,
      lift_mm: adjust.liftMm,
      thumb_x: pose.thumbDirImg[0],
      thumb_y: pose.thumbDirImg[1],
      station_px: [...pose.stationPx],
      finger_width_px: pose.fingerWidthPx,
      px_per_mm: pose.pxPerMm,
      depth_mm: pose.depthMm,
      focal_px: pose.focalPx,
      finger_axis_deg: pose.fingerAxisDeg,
      thumb_dir_img: [...pose.thumbDirImg],
      toggle_dir_img: [...pose.toggleDirImg],
      projected: {
        hole_centre: [...pose.projected.holeCentre],
        screen_centre: [...pose.projected.screenCentre],
        toggle: [...pose.projected.toggle],
      },
    },
    ring_fitter: {
      version: 1,
      photo: scene.photo.fileName,
      camera: "origin, looks down -Z, +Y up, pinhole",
      matrix_note: "column-major, ring-local mm to camera mm",
      finger_marks_px: {
        base: stored.base,
        joint: stored.joint,
        thumb: stored.thumb,
        edge_a: marks.edgeA,
        edge_b: marks.edgeB,
        flip_toggle: marks.flipToggle === true,
      },
      finger_frame_matrix_colmajor: [...pose.fingerMatrix],
      // Screen UI for the final render (resolved by id in pipeline/assets/ui/manifest.json).
      screen: screenPoseDocument(look.screen),
      sliders: {
        [RING_TARGETS.focal]: camera.focalMmFf,
        [RING_TARGETS.size]: adjust.sizeFactor,
        [RING_TARGETS.ringSize]: String(pose.ringSizeUs),
        [RING_TARGETS.station]: adjust.station,
        [RING_TARGETS.along]: adjust.alongMm,
        [RING_TARGETS.across]: adjust.acrossMm,
        [RING_TARGETS.lift]: adjust.liftMm,
        [RING_TARGETS.roll]: adjust.rollDeg,
        [RING_TARGETS.tilt]: adjust.tiltDeg,
        [RING_TARGETS.twist]: adjust.twistDeg,
        [RING_TARGETS.flipToggle]: values[RING_TARGETS.flipToggle] === true,
        [RING_TARGETS.finish]: look.finish,
        [RING_TARGETS.shadowStrength]: look.shadowStrength,
        [RING_TARGETS.shadowReach]: look.shadowReachPct,
        [RING_TARGETS.screenUi]: look.screen.id,
        [RING_TARGETS.screenBrightness]: look.screen.brightness,
        [RING_TARGETS.screenOffsetX]: look.screen.label.offsetX,
        [RING_TARGETS.screenOffsetY]: look.screen.label.offsetY,
        [RING_TARGETS.screenScale]: look.screen.label.scale,
        [RING_TARGETS.screenRotation]: look.screen.label.rotationDeg,
        [RING_TARGETS.screenFit]: look.screen.label.fit,
      },
      // Light, material and photo match. The final render reads `derived`.
      look: buildLookDocument(
        look.finish,
        look.light,
        look.material,
        look.match,
        { reachPct: look.shadowReachPct, strength: look.shadowStrength },
        pose.fingerWidthPx,
      ),
    },
  };
}

/**
 * Saves a file through a temporary link. Deviation from the Toolcraft kit: the
 * kit reserves artifact encoding and downloads for its runtime export, which
 * offers 2K / 4K / 8K only. The brief requires native and 2x files and a pose
 * file, so these three actions own their download. See the agent worklog.
 */
function saveBlob(blob: Blob, fileName: string): void {
  const bridge = getBridge();
  if (bridge?.saveBytes) {
    void blob
      .arrayBuffer()
      .then((buffer) => bridge.saveBytes?.(new Uint8Array(buffer), fileName))
      .then((saved) => {
        if (saved) toast.success(`Saved ${saved}`);
      });
    return;
  }
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = fileName;
  anchor.style.display = "none";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

/**
 * Photo plus ring at the photo's native pixel grid times `scale`. The ring is
 * rendered offscreen at that size with supersampling, not at viewer size.
 */
async function savePhotoResolutionPng(
  scenes: readonly RingSceneEntry[],
  image: HTMLImageElement | ImageBitmap,
  scale: 1 | 2,
  reportProgress: (progress: number) => void,
): Promise<string> {
  const scene = scenes[0];
  const width = scene.camera.width * scale;
  const height = scene.camera.height * scale;
  const surface = new OffscreenCanvas(width, height);
  const context = surface.getContext("2d");
  if (!context) throw new Error("A 2D canvas is not available.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  reportProgress(0.3);
  for (const ring of scenes) drawRing(context, ring, scale, 0, 0, scale, ring.id);
  reportProgress(0.6);
  const blob = await surface.convertToBlob({ type: "image/png" });
  const fileName = `${baseName(scene.photo.fileName)}_ringher${scale === 2 ? "@2x" : ""}.png`;
  saveBlob(blob, fileName);
  reportProgress(1);
  return `${fileName} (${width} x ${height})`;
}

export function readFinalResults(
  values: Readonly<Record<string, unknown>>,
): Readonly<Record<string, FinalRenderResult>> {
  const value = values[RING_TARGETS.finalResults];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, FinalRenderResult>)
    : {};
}

const RENDER_TOAST = "ring-final-render";
let renderRunning = false;

/** Sends the original photo bytes and the pose to the backend, then follows the job. */
async function runFinalRender(
  context: Parameters<ToolcraftPanelActionHandler>[0],
  scenes: readonly RingSceneEntry[],
): Promise<void> {
  if (renderRunning) {
    toast.error("A final render is running. Wait until it ends.");
    return;
  }
  const { dispatch, state } = context;
  // Finish, screen and photo are shared by all rings: the first ring gives them.
  const scene = scenes[0];
  const poses = buildRingPoseDocuments(scenes, state.values);
  if (!scene || poses.length === 0) return;
  renderRunning = true;
  toast.loading("Final render: sending the photo", { id: RENDER_TOAST });
  try {
    const controller = new AbortController();
    const photo = await context.resolveMediaResource(scene.photo.resourceRef, { signal: controller.signal });
    if (!photo) throw new Error("The original photo file is not available. Load the photo again.");
    // A library screen goes with the job: Blender places the same image with the same label formulas.
    const customId = customScreenId(scene.look.screen.id);
    const screenImage = customId ? await loadScreenImage(customId) : null;
    if (customId && !screenImage) {
      throw new Error("The screen image is not in the Screens library or in this project. Pick the screen again.");
    }
    let job = await startRenderJob({
      ai: state.values[RING_TARGETS.aiPass] === true,
      finish: scene.look.finish,
      photo,
      photoName: scene.photo.fileName,
      // One ring keeps the single pose of old projects; more rings go as a list.
      ...(poses.length === 1 ? { pose: poses[0] } : { poses }),
      screen: screenImage ? { bytes: screenImage.bytes, mimeType: screenImage.mimeType } : undefined,
    });
    while (job.status === "running") {
      context.reportProgress(job.progress);
      toast.loading(`Final render: ${job.stage} (${job.seconds} s)`, { id: RENDER_TOAST });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      job = await readRenderJob(job.id);
    }
    if (job.status === "error") {
      throw new Error(`${job.error ?? "The render failed."}${job.logTail ? `\n${job.logTail}` : ""}`);
    }
    const result: FinalRenderResult = {
      blenderPath: job.files.blender,
      dir: job.dir,
      finalPath: job.files.final,
      note: job.note,
      seconds: job.seconds,
    };
    dispatch({
      label: "Final render",
      type: "controls.apply",
      values: {
        [RING_TARGETS.finalResults]: { ...readFinalResults(state.values), [scene.photo.fileName]: result },
        [RING_TARGETS.showFinal]: true,
      },
    });
    context.reportProgress(1);
    const failedAi = job.note.includes("failed") || job.note.includes("skipped");
    (failedAi ? toast.warning : toast.success)(
      `Final render done in ${job.seconds} s.${job.note ? ` ${job.note}` : ""}`,
      { duration: failedAi ? 20000 : 6000, id: RENDER_TOAST },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    toast.error(message, { duration: 30000, id: RENDER_TOAST });
    context.reportFeedback({ code: "ring-final-render-failed", message });
  } finally {
    renderRunning = false;
  }
}

export const ringPanelActionHandler: ToolcraftPanelActionHandler = (context) => {
  const { action, dispatch, state } = context;
  const scene = readRingScene(state as RingReadonlyState);
  // Final render and exports take every ring with complete marks; the active ring can be one without marks.
  const posed = readPosedScenes(state as RingReadonlyState);

  if (action.value === RING_ACTIONS.allProjects) {
    const bridge = getBridge();
    if (bridge?.goHome) void bridge.goHome();
    else toast.error("Projects need the RingHer Mac app.");
    return;
  }

  if (action.value === RING_ACTIONS.rotate180) {
    // A half turn about the screen normal: the toggle goes to the other side of the finger.
    dispatch({
      label: "Rotate ring 180°",
      target: RING_TARGETS.flipToggle,
      type: "controls.setValue",
      value: state.values[RING_TARGETS.flipToggle] !== true,
    });
    return;
  }

  if (action.value === RING_ACTIONS.clearMarks) {
    if (!scene) return;
    const store = { ...readMarksStore(state.values) };
    delete store[scene.photo.fileName];
    dispatch({
      label: "Clear marks",
      target: RING_TARGETS.marks,
      type: "controls.setValue",
      value: store,
    });
    return;
  }

  if (action.value === RING_ACTIONS.autoLight) {
    if (!scene?.pose) {
      toast.error("Load a photo and mark the finger first.");
      return;
    }
    const image = recallPhoto(scene.photo.resourceRef);
    const estimate = image
      ? estimateLightFromPhoto(image, scene.pose.stationPx, scene.pose.fingerWidthPx, scene.pose.fingerAxisDeg)
      : null;
    if (!estimate) {
      toast.error("The photo is not ready. Try again.");
      return;
    }
    dispatch({
      label: "Auto light from photo",
      type: "controls.apply",
      values: {
        [RING_TARGETS.keyAngle]: estimate.keyAngleDeg,
        [RING_TARGETS.keyHeight]: estimate.keyHeightDeg,
        [RING_TARGETS.keyWarmth]: estimate.keyWarmth,
      },
    });
    toast.success(
      `Estimate: key angle ${estimate.keyAngleDeg}°, height ${estimate.keyHeightDeg}°, warmth ${estimate.keyWarmth.toFixed(2)}.`,
    );
    return;
  }

  if (action.value === RING_ACTIONS.finalRender) {
    if (posed.length === 0) {
      toast.error("Load a photo and mark the finger first.");
      return;
    }
    return runFinalRender(context, posed);
  }
  if (action.value === RING_ACTIONS.renderFinishes) {
    if (posed.length === 0) {
      toast.error("Load a photo and mark the finger first.");
      return;
    }
    const bridge = getBridge();
    const projectId = currentProjectId();
    if (!bridge?.renderFinishes || !projectId) {
      toast.error("Render all finishes needs a project in the RingHer Mac app.");
      return;
    }
    // Main reads the project from disk, so save the last edits first.
    return flushProjectSave()
      .then(() => bridge.renderFinishes?.(projectId))
      .then((result) => {
        if (result && !result.started && result.message && result.reason !== "blender") toast.error(result.message);
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error));
      });
  }
  if (action.value === RING_ACTIONS.finalSave || action.value === RING_ACTIONS.finalOpen) {
    const result = scene ? readFinalResults(state.values)[scene.photo.fileName] : undefined;
    if (!result) {
      toast.error("There is no final render for this photo. Select Final render first.");
      return;
    }
    const bridge = getBridge();
    if (action.value === RING_ACTIONS.finalOpen) {
      return (bridge?.showInFinder ? bridge.showInFinder(result.dir) : openRenderFolder(result.dir)).catch(
        (error: unknown) => {
          toast.error(error instanceof Error ? error.message : String(error));
        },
      );
    }
    const fileName = result.finalPath.split("/").pop() ?? "ringher_final.png";
    if (bridge?.saveRenderFile) {
      return bridge.saveRenderFile(result.finalPath, fileName).then((saved) => {
        if (saved) toast.success(`Saved ${saved}`);
      });
    }
    // The backend sends the file as an attachment, so the page stays open.
    window.location.assign(renderFileUrl(result.finalPath, true));
    return;
  }

  if (
    action.value !== RING_ACTIONS.exportNative &&
    action.value !== RING_ACTIONS.exportDouble &&
    action.value !== RING_ACTIONS.exportPose
  ) {
    return;
  }

  if (posed.length === 0) {
    throw new Error("Load a photo and mark the finger first.");
  }

  if (action.value === RING_ACTIONS.exportPose) {
    // One ring: the one pose document as before. More rings: a list with one document for each ring.
    const documents = buildRingPoseDocuments(posed, state.values);
    const text = JSON.stringify(documents.length === 1 ? documents[0] : documents, null, 1);
    saveBlob(
      new Blob([text], { type: "application/json" }),
      `${baseName(posed[0].photo.fileName)}_pose_hand.json`,
    );
    return;
  }

  const scale = action.value === RING_ACTIONS.exportDouble ? 2 : 1;
  const controller = new AbortController();
  return preparePhoto(posed[0], context.resolveMediaResource, controller.signal).then((image) => {
    if (!image) throw new Error("The photo is not available.");
    return savePhotoResolutionPng(posed, image, scale, context.reportProgress);
  });
};
