import { getBackendUrl } from "./host";

/** One finished final render of a photo, kept in runtime state. */
export type FinalRenderResult = Readonly<{
  /** Blender result (always present). */
  blenderPath: string;
  dir: string;
  /** File shown and saved: the AI locked result if it exists, else the Blender result. */
  finalPath: string;
  note: string;
  seconds: number;
}>;

export type RenderJob = Readonly<{
  dir: string;
  error: string | null;
  files: Readonly<Record<string, string>>;
  id: string;
  logTail: string;
  note: string;
  progress: number;
  /** Ring in progress (1 based, render order) and the number of rings of the job. */
  ring?: number;
  rings?: number;
  seconds: number;
  stage: string;
  status: "running" | "done" | "error";
}>;

const OFFLINE =
  "The render backend does not answer. Start RingHer with `npm run studio` (or use the Mac app), then render again.";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${getBackendUrl()}${path}`, init);
  } catch {
    throw new Error(OFFLINE);
  }
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `The render backend answered ${response.status}.`);
  return body;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** Most rings in one photo (server/multi-ring.mjs MAX_RINGS). */
export const MAX_RENDER_RINGS = 6;

/**
 * Starts a final render. Send `poses` (1 to 6 pose documents, one for each ring) or the
 * present single `pose`. Two or more rings render one at a time in `ring_<k>/` of the
 * job folder; the job still has one final PNG (`files.final`).
 */
export function startRenderJob(request: {
  ai: boolean;
  finish: string;
  photo: Uint8Array;
  photoName: string;
  /** Library screen image on the ring (pose.ring_fitter.screen.id = "custom:<id>"). */
  screen?: { bytes: Uint8Array; mimeType: string };
} & ({ pose: unknown; poses?: undefined } | { pose?: undefined; poses: readonly unknown[] })): Promise<RenderJob> {
  if (request.poses && (request.poses.length < 1 || request.poses.length > MAX_RENDER_RINGS)) {
    return Promise.reject(new Error(`A final render needs 1 to ${MAX_RENDER_RINGS} rings, not ${request.poses.length}.`));
  }
  return call<RenderJob>("/api/jobs", {
    body: JSON.stringify({
      ai: request.ai,
      finish: request.finish,
      photoBase64: toBase64(request.photo),
      photoName: request.photoName,
      ...(request.poses ? { poses: request.poses } : { pose: request.pose }),
      ...(request.screen
        ? { screenBase64: toBase64(request.screen.bytes), screenMimeType: request.screen.mimeType }
        : {}),
    }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
}

export function readRenderJob(id: string): Promise<RenderJob> {
  return call<RenderJob>(`/api/jobs/${id}`);
}

/** Address of a file inside the renders folder. */
export function renderFileUrl(path: string, download = false): string {
  return `${getBackendUrl()}/api/file?p=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
}

export function openRenderFolder(dir: string): Promise<unknown> {
  return call(`/api/open?p=${encodeURIComponent(dir)}`, { method: "POST" });
}
