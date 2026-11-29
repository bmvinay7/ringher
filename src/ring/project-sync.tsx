import * as React from "react";

import type { ToolcraftImageAsset } from "@/toolcraft/runtime";
import {
  useToolcraftDispatch,
  useToolcraftMediaPresentationUrls,
  useToolcraftSelector,
} from "@/toolcraft/runtime/react";
import { toast } from "@/toolcraft/ui";

import {
  currentProjectId,
  getBackendUrl,
  getBridge,
  renderStepFinish,
  setProjectSaveFlush,
  type ProjectPhoto,
  type RenderStepReport,
} from "./host";
import { projectWindowTitle } from "./compare-keys";
import { openPhoto, pressFinalRender } from "./host-commands";
import { recallPhoto } from "./photo-cache";
import { renderFileUrl } from "./render-client";
import { readFinalResults } from "./ring-export";
import { readRings } from "./ring-list";
import { buildRingScenes, readPhotoAsset } from "./ring-state";
import { RING_TARGETS } from "./ring-targets";
import { setProjectScreenCopies } from "./screen-source";

const SAVE_DELAY_MS = 900;
const THUMB_WIDTH = 640;
const THUMB_HEIGHT = 480;
const STEP_TOAST = "ring-render-all";
/** The editor gives up on one Render all step of one ring after this time; each further ring adds its share. Main has its own, longer limit. */
const STEP_LIMIT_MS = 9 * 60 * 1000;
const MAX_STEP_RINGS = 6;

/** True when main loaded this page for a Render all step (`&render=1`). */
function renderStepPage(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("render") === "1";
}

async function backendBusy(): Promise<boolean | null> {
  try {
    const response = await fetch(`${getBackendUrl()}/api/health`);
    const body = (await response.json()) as { busy?: boolean };
    return body.busy === true;
  } catch {
    return null;
  }
}

function errorToasts(): Element[] {
  return Array.from(document.querySelectorAll('[data-sonner-toast][data-type="error"]'));
}

function fullPath(dir: string, file: string): string {
  return file.startsWith("/") ? file : `${dir.replace(/\/$/u, "")}/${file}`;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

async function finalImage(values: Readonly<Record<string, unknown>>, photoName: string): Promise<ImageBitmap | null> {
  const result = readFinalResults(values)[photoName];
  if (!result || values[RING_TARGETS.showFinal] === false) return null;
  try {
    const response = await fetch(renderFileUrl(result.finalPath));
    if (!response.ok) return null;
    return await createImageBitmap(await response.blob());
  } catch {
    return null;
  }
}

/**
 * A 4:3 JPEG of the photo with the ring, centred on the ring. It uses the
 * final render when one is shown, else the photo plus the live ring layer.
 */
async function makeThumb(photo: ToolcraftImageAsset, values: Readonly<Record<string, unknown>>): Promise<Uint8Array | null> {
  const width = photo.sourceSize.width;
  const height = photo.sourceSize.height;
  const source = recallPhoto(photo.resourceRef);
  if (!source || !width || !height) return null;
  const final = await finalImage(values, photo.fileName);

  // Centre on the rings: one ring keeps the 70% crop, more rings widen it to hold every ring.
  const centres = buildRingScenes(photo, values).flatMap((scene) => (scene.pose ? [scene.pose.projected.holeCentre] : []));
  const fullH = Math.min(height, (width * 3) / 4);
  let cropH = centres.length > 0 ? fullH * 0.7 : fullH;
  let centre: readonly number[] = [width / 2, height / 2];
  if (centres.length > 0) {
    const xs = centres.map((point) => point[0]);
    const ys = centres.map((point) => point[1]);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    centre = [(minX + maxX) / 2, (minY + maxY) / 2];
    if (centres.length > 1) {
      const margin = fullH * 0.2;
      cropH = Math.min(fullH, Math.max(cropH, maxY - minY + 2 * margin, ((maxX - minX + 2 * margin) * 3) / 4));
    }
  }
  const cropW = (cropH * 4) / 3;
  const x = Math.min(width - cropW, Math.max(0, centre[0] - cropW / 2));
  const y = Math.min(height - cropH, Math.max(0, centre[1] - cropH / 2));

  const canvas = document.createElement("canvas");
  canvas.width = THUMB_WIDTH;
  canvas.height = THUMB_HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  const k = THUMB_WIDTH / cropW;
  const drawPhotoSpace = (image: CanvasImageSource, px: number, py: number, pw: number, ph: number) => {
    context.drawImage(image, (px - x) * k, (py - y) * k, pw * k, ph * k);
  };
  if (final) {
    drawPhotoSpace(final, 0, 0, width, height);
    final.close();
  } else {
    drawPhotoSpace(source, 0, 0, width, height);
    // One layer canvas for each ring.
    for (const layer of document.querySelectorAll<HTMLCanvasElement>("canvas[data-ring-layer]")) {
      const rect = layer.dataset.ringRect?.split(",").map(Number);
      if (layer.style.display !== "none" && rect && rect.length === 4 && rect.every(Number.isFinite)) {
        drawPhotoSpace(layer, rect[0], rect[1], rect[2], rect[3]);
      }
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.86));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/**
 * Mac app: loads the project named in the page address into the editor, then
 * saves every change back to it (values, photo and a thumbnail for Home).
 */
export function useProjectSync(): void {
  const projectId = React.useMemo(currentProjectId, []);
  // A Render all finishes step page renders with a finish override and never saves the project.
  const variantFinish = React.useMemo(renderStepFinish, []);
  const bridge = getBridge();
  const dispatch = useToolcraftDispatch();
  const values = useToolcraftSelector((state) => state.values);
  const mediaAssets = useToolcraftSelector((state) => state.mediaAssets);
  const photo = useToolcraftSelector(readPhotoAsset);
  const photoAssets = React.useMemo(() => (photo ? [photo] : []), [photo]);
  const photoUrl = useToolcraftMediaPresentationUrls(photoAssets).get(photo?.id ?? "");

  const [loaded, setLoaded] = React.useState(false);
  const savedPhotoName = React.useRef<string | null>(null);
  const latest = React.useRef({ mediaAssets, photo });
  latest.current = { mediaAssets, photo };

  // Load once.
  React.useEffect(() => {
    if (!projectId || !bridge?.loadProject) return;
    let cancelled = false;
    void (async () => {
      const data = await bridge.loadProject?.(projectId);
      if (cancelled) return;
      if (!data && renderStepPage() && bridge.claimRenderStep && bridge.reportRenderStep) {
        if (await bridge.claimRenderStep(projectId)) {
          await bridge.reportRenderStep(projectId, { reason: "The project was not found.", status: "failed" });
        }
        return;
      }
      if (!data) {
        toast.error("This project was not found. It may have been moved to the Trash.");
        await bridge.goHome?.();
        return;
      }
      // Library screens: the project keeps a copy of each one it used (library first, copy second).
      setProjectScreenCopies(data.screens ?? []);
      // The editor keeps the last session. Start from a clean state.
      for (const asset of latest.current.mediaAssets) dispatch({ mediaId: asset.id, type: "media.delete" });
      // Ring settings go back to their defaults. The photo target stays, or the import fails.
      dispatch({
        label: "Open project",
        targets: Object.values(RING_TARGETS).filter((target) => target !== RING_TARGETS.photo),
        type: "controls.resetTargets",
      });
      await openPhoto({ ...data.photo, type: "open-photo" });
      const deadline = Date.now() + 8000;
      while (latest.current.photo?.fileName !== data.photo.name && Date.now() < deadline) await wait(80);
      // Marks, the ring list and final results are kept for each photo name. Start them from this project only.
      for (const target of [RING_TARGETS.marks, RING_TARGETS.rings, RING_TARGETS.finalResults]) {
        dispatch({ history: "skip", target, type: "controls.setValue", value: data.project.values?.[target] ?? {} });
      }
      for (const [target, value] of Object.entries(data.project.values ?? {})) {
        if (target === RING_TARGETS.photo) continue;
        dispatch({ history: "skip", target, type: "controls.setValue", value });
      }
      savedPhotoName.current = data.photo.name;
      document.title = projectWindowTitle(data.project.name);
      if (!cancelled) setLoaded(true);
    })().catch(async (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`The project did not open: ${message}`);
      if (renderStepPage() && bridge.claimRenderStep && bridge.reportRenderStep && (await bridge.claimRenderStep(projectId))) {
        await bridge.reportRenderStep(projectId, { reason: `The project did not open: ${message}`, status: "failed" });
      }
    });
    return () => {
      cancelled = true;
    };
    // The project loads one time for each page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Saves run one after another: the store writes each project through one temp file.
  const saveChain = React.useRef<Promise<void>>(Promise.resolve());
  const latestSave = React.useRef({ photo, photoUrl, values });
  latestSave.current = { photo, photoUrl, values };

  const saveNow = React.useCallback((): Promise<void> => {
    if (variantFinish) return Promise.resolve();
    const run = async () => {
      const { photo: current, photoUrl: url, values: snapshot } = latestSave.current;
      if (!projectId || !bridge?.saveProject || !current) return;
      let newPhoto: ProjectPhoto | undefined;
      if (current.fileName !== savedPhotoName.current && url) {
        const blob = await (await fetch(url)).blob();
        newPhoto = {
          bytes: new Uint8Array(await blob.arrayBuffer()),
          mimeType: blob.type || "image/jpeg",
          name: current.fileName,
        };
      }
      await wait(250); // the ring layer draws on the next frame
      const thumb = (await makeThumb(current, snapshot)) ?? undefined;
      const plain: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(snapshot)) if (key !== RING_TARGETS.photo) plain[key] = value;
      await bridge.saveProject(projectId, { photo: newPhoto, thumb, values: plain });
      if (newPhoto) savedPhotoName.current = newPhoto.name;
    };
    const next = saveChain.current.then(run, run);
    saveChain.current = next.catch(() => {});
    return next;
  }, [bridge, projectId, variantFinish]);

  // Other modules (Render all finishes) flush a pending autosave before main reads the project.
  React.useEffect(() => {
    if (!loaded || !projectId || variantFinish) return;
    setProjectSaveFlush(saveNow);
    return () => {
      setProjectSaveFlush(null);
    };
  }, [loaded, projectId, saveNow, variantFinish]);

  // Save after each change.
  React.useEffect(() => {
    if (!loaded || !projectId || !bridge?.saveProject || !photo || variantFinish) return;
    const timer = window.setTimeout(() => {
      saveNow().catch((error: unknown) => {
        toast.error(`The project was not saved: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, SAVE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [bridge, loaded, photo, photoUrl, projectId, saveNow, values, variantFinish]);

  // Render all: one step for this project (main loads the page with &render=1).
  const stepStarted = React.useRef(false);
  React.useEffect(() => {
    if (!loaded || !projectId || !renderStepPage() || stepStarted.current) return;
    if (!bridge?.claimRenderStep || !bridge.reportRenderStep) return;
    stepStarted.current = true;
    const claim = bridge.claimRenderStep;
    const report = bridge.reportRenderStep;

    const runStep = async (): Promise<RenderStepReport> => {
      const photoName = savedPhotoName.current ?? "";
      // The photo and the ring must be ready before the press.
      let deadline = Date.now() + 8000;
      while (latest.current.photo?.fileName !== photoName && Date.now() < deadline) await wait(100);
      const current = latest.current.photo;
      if (!current || current.fileName !== photoName) return { reason: "The photo did not load.", status: "failed" };
      // Any ring with complete marks renders (the active ring can be one without marks).
      const anyPose = () => buildRingScenes(current, latestSave.current.values).some((scene) => scene.pose !== null);
      deadline = Date.now() + 10000;
      while (!anyPose() && Date.now() < deadline) await wait(100);
      if (!anyPose()) {
        return { reason: "The finger marks are not complete.", status: "skipped" };
      }
      if (variantFinish && latestSave.current.values[RING_TARGETS.finish] !== variantFinish) {
        return { reason: "The finish did not apply.", status: "failed" };
      }
      await wait(600); // the ring layer draws

      const resultKey = (values: Readonly<Record<string, unknown>>) => {
        const result = readFinalResults(values)[photoName];
        return result ? `${result.dir}|${result.finalPath}` : "";
      };
      const before = resultKey(latestSave.current.values);
      const oldErrors = new Set(errorToasts());

      // Never start a render while another one runs.
      deadline = Date.now() + 120000;
      while ((await backendBusy()) === true && Date.now() < deadline) await wait(1000);
      if (!(await pressFinalRender())) return { reason: "The Final render button was not available.", status: "failed" };

      const ringCount = Math.min(MAX_STEP_RINGS, Math.max(1, readRings(latestSave.current.values, photoName).rings.length));
      const stepLimitMs = STEP_LIMIT_MS * ringCount;
      const started = Date.now();
      let seenBusy = false;
      let idleSince = 0;
      for (;;) {
        await wait(1000);
        const values = latestSave.current.values;
        if (resultKey(values) !== before) {
          const result = readFinalResults(values)[photoName];
          return {
            finalPath: result ? fullPath(result.dir, result.finalPath) : undefined,
            seconds: result?.seconds,
            status: "rendered",
          };
        }
        const busy = await backendBusy();
        const newError = errorToasts().find((item) => !oldErrors.has(item));
        const reason = newError?.textContent?.trim().split("\n")[0] || "";
        if (busy === true) {
          seenBusy = true;
          idleSince = 0;
        } else if (newError) {
          return { reason: reason || "The render failed.", status: "failed" };
        } else if (seenBusy) {
          // The job ended. Give the page a moment to show the result.
          idleSince ||= Date.now();
          if (Date.now() - idleSince > 5000) return { reason: reason || "The render ended without a result.", status: "failed" };
        } else if (busy === null) {
          return { reason: "The render backend does not answer.", status: "failed" };
        } else if (Date.now() - started > 20000) {
          return { reason: reason || "The render did not start.", status: "failed" };
        }
        if (Date.now() - started > stepLimitMs) return { reason: "The render took too long.", status: "failed" };
      }
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") void bridge.stopRenderAll?.();
    };
    void (async () => {
      const step = await claim(projectId);
      if (!step) return;
      window.addEventListener("keydown", onKey, true);
      const title = step.finish ? "Render all finishes" : "Render all";
      toast.info(`${title}: ${step.index + 1} of ${step.total}. Press Escape to stop.`, {
        duration: Number.POSITIVE_INFINITY,
        id: STEP_TOAST,
      });
      let result: RenderStepReport;
      try {
        result = await runStep();
      } catch (error) {
        result = { reason: error instanceof Error ? error.message : String(error), status: "failed" };
      }
      // Keep the result in the project before main loads the next one (not for a finish step).
      if (result.status === "rendered" && !variantFinish) await saveNow().catch(() => {});
      await report(projectId, variantFinish ? { ...result, finish: variantFinish } : result);
    })().finally(() => {
      window.removeEventListener("keydown", onKey, true);
    });
  }, [bridge, loaded, projectId, saveNow, variantFinish]);
}
