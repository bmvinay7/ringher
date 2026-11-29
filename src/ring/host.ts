/**
 * Host bridge. In the browser the app talks to the local render backend
 * (npm run studio). In the Mac app the Electron preload script provides
 * `window.ringFitter` with the backend address and native dialogs.
 */
export type RingFitterBridge = Readonly<{
  backendUrl?: string;
  /** Native "Save As" for a finished render file. Resolves to the saved path or null. */
  saveRenderFile?: (sourcePath: string, suggestedName: string) => Promise<string | null>;
  /** Native "Save As" for bytes made in the page (PNG, pose file). */
  saveBytes?: (bytes: Uint8Array, suggestedName: string) => Promise<string | null>;
  showInFinder?: (path: string) => Promise<void>;
  /** Projects. The editor uses load, save and goHome. */
  loadProject?: (id: string) => Promise<LoadedProject | null>;
  saveProject?: (id: string, patch: ProjectPatch) => Promise<unknown>;
  goHome?: () => Promise<void>;
  /** Render all, editor side: claims the current step (null when this page has no step) and reports its result. */
  claimRenderStep?: (id: string) => Promise<RenderStep | null>;
  reportRenderStep?: (id: string, report: RenderStepReport) => Promise<boolean>;
  stopRenderAll?: () => Promise<boolean>;
  /** Render all finishes: one final render of the project for each finish. */
  renderFinishes?: (id: string) => Promise<RenderRunStart>;
  /** Screens library. */
  listScreens?: () => Promise<readonly ScreenSummary[]>;
  addScreensDialog?: () => Promise<readonly string[]>;
  addScreensFromFiles?: (files: File[]) => Promise<readonly string[]>;
  renameScreen?: (id: string, name: string) => Promise<unknown>;
  removeScreen?: (id: string) => Promise<unknown>;
  getScreenImage?: (id: string) => Promise<ScreenImage | null>;
  /** Menu commands from the Mac app, for example "open-photo" with file bytes. */
  onCommand?: (listener: (command: RingFitterCommand) => void) => () => void;
}>;

/**
 * One step of a Render all run, as main gives it to the editor. index is 0-based.
 * finish: set for a Render all finishes step (the page renders the project with this finish).
 */
export type RenderStep = Readonly<{ id: string; index: number; name: string; total: number; finish?: string | null }>;

export type RenderRunStart = Readonly<{
  started: boolean;
  rendering?: number;
  skipped?: number;
  message?: string;
  reason?: "blender";
  /** Render all finishes: the run folder. */
  folder?: string;
}>;

export type RenderStepReport = Readonly<{
  /** Render all finishes: the finish of the step that reports. */
  finish?: string;
  status: "rendered" | "skipped" | "failed";
  reason?: string;
  finalPath?: string;
  /** Render time from the backend job. */
  seconds?: number;
}>;

export type ScreenSummary = Readonly<{ id: string; name: string; width: number; height: number; thumb: string | null }>;

export type ScreenImage = Readonly<{ bytes: Uint8Array; mimeType: string; width: number; height: number }>;

export type ProjectPhoto = Readonly<{ bytes: Uint8Array; name: string; mimeType: string }>;

export type LoadedProject = Readonly<{
  project: Readonly<{ id: string; name: string; photoName: string; values: Readonly<Record<string, unknown>> }>;
  photo: ProjectPhoto;
  /** Copies of the library screens this project used (project folder `screens/`). */
  screens?: readonly (ScreenImage & Readonly<{ id: string }>)[];
}>;

export type ProjectPatch = Readonly<{
  values: Readonly<Record<string, unknown>>;
  thumb?: Uint8Array;
  photo?: ProjectPhoto;
}>;

export type RingFitterCommand =
  | Readonly<{ type: "open-photo"; name: string; bytes: Uint8Array; mimeType: string }>
  | Readonly<{ type: "export-png" | "final-render" }>
  /** Edit > Duplicate Ring. The ring canvas listens for it (ring-canvas.tsx). */
  | Readonly<{ type: "duplicate-ring" }>
  /** The Screens library changed. */
  | Readonly<{ type: "screens-changed" }>;

declare global {
  interface Window {
    ringFitter?: RingFitterBridge;
  }
}

export function getBridge(): RingFitterBridge | null {
  return typeof window !== "undefined" && window.ringFitter ? window.ringFitter : null;
}

export function getBackendUrl(): string {
  return getBridge()?.backendUrl ?? "http://127.0.0.1:3003";
}

/** The project id from the page address (`/?project=<id>`), or null. */
export function currentProjectId(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("project");
}

/**
 * The finish of a Render all finishes step page (`&render=1&finish=<finish>`), or null.
 * Such a page renders and never saves the project.
 */
export function renderStepFinish(): string | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  return params.get("render") === "1" ? params.get("finish") || null : null;
}

let pendingProjectSave: (() => Promise<void>) | null = null;

/** The project sync registers its "save now" here, so other modules can flush a pending autosave. */
export function setProjectSaveFlush(flush: (() => Promise<void>) | null): void {
  pendingProjectSave = flush;
}

/** Saves the open project now (no-op outside a project). */
export async function flushProjectSave(): Promise<void> {
  if (pendingProjectSave) await pendingProjectSave();
}
