// RingHer Mac app: Electron main process.
// It starts the render backend in this process, serves the built page from a
// local server with a fixed address, and gives the page native dialogs and menus.
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, screen, session, shell } from "electron";

import {
  CONTACT_SHEET_FILE,
  contactSheetLayout,
  FINISH_VARIANTS,
  finishFileName,
  finishFolderName,
  finishLabel,
  isFinish,
} from "../server/finish-variants.mjs";
import { jobTimeLimitMs } from "../server/multi-ring.mjs";
import { BLENDER_PATH, createRenderBackend, safeName, timestamp } from "../server/render-backend.mjs";
import { createProjectStore } from "./projects.mjs";
import { createScreenStore, SCREEN_FILE_TYPES } from "./screens.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const APP_NAME = "RingHer";
/**
 * Data folder name: the settings folder (window state, the saved workspace and
 * the look clipboard of the page) and the Documents folder (projects, screens,
 * renders). RINGHER_DATA_DIR moves both into one folder (for tests).
 */
const DATA_NAME = "RingHer";
const DATA_DIR = process.env.RINGHER_DATA_DIR || "";
/** The page title in the signed index.html. The window shows the app name for it. */
const BOOTSTRAP_TITLE = "Ring Fitter";
/**
 * Test switch RINGHER_BACKGROUND=1: the app never comes to the front. The window
 * stays hidden but paints, there is no Dock icon, no native dialog, no Finder
 * window and no Dock progress. Without the variable nothing changes.
 */
const BACKGROUND = process.env.RINGHER_BACKGROUND === "1";
// The page address must be the same at each launch. The saved workspace
// (last photo, marks) is stored for this address.
const UI_PORT = 38417;
const DEV_URL = process.env.RINGHER_DEV_URL || "";
const PHOTO_TYPES = ["png", "jpg", "jpeg", "webp", "heic"];
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

app.setName(APP_NAME);
// The dev app keeps its own settings, apart from the installed app.
app.setPath("userData", DATA_DIR ? path.join(DATA_DIR, "settings")
  : path.join(app.getPath("appData"), app.isPackaged ? DATA_NAME : `${DATA_NAME} Dev`));
if (BACKGROUND && process.platform === "darwin") app.setActivationPolicy("accessory");
if (process.env.RINGHER_DEBUG === "1") {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.RINGHER_DEBUG_PORT || "9333");
}

const rendersRoot = DATA_DIR ? path.join(DATA_DIR, "documents") : app.isPackaged
  ? path.join(app.getPath("documents"), DATA_NAME)
  : path.join(appRoot, "renders");
const pipelineDir = app.isPackaged
  ? path.join(process.resourcesPath, "pipeline")
  : path.join(appRoot, "pipeline");
const statePath = path.join(app.getPath("userData"), "window-state.json");

let mainWindow = null;
/** The render backend (getJob, listen), ready after start(). */
let backend = null;
/** The project store, ready after start(). */
let projects = null;
/** The screens library, ready after start(). */
let screens = null;
let backendUrl = "";
let uiOrigin = "";
let rendererReady = false;
/** Commands that wait until the page listens. */
const pendingCommands = [];
/** Photo paths that came in before the app was ready. */
const pendingFiles = [];

// ---------------------------------------------------------------------------
// Small helpers

function readState() {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
}

function writeState(patch) {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify({ ...readState(), ...patch }, null, 1));
  } catch {
    // The window state is a comfort only.
  }
}

/** True for an address on this Mac (the page server, the render backend, the Vite dev server). */
function isLocalUrl(url) {
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Opens a folder in Finder. In background test mode it only logs the path. */
function openInFinder(target) {
  if (BACKGROUND) {
    console.log(`[background] open in Finder: ${target}`);
    return Promise.resolve("");
  }
  return shell.openPath(target);
}

/** Shows a file in Finder. In background test mode it only logs the path. */
function showInFinder(target) {
  if (BACKGROUND) console.log(`[background] show in Finder: ${target}`);
  else shell.showItemInFolder(target);
}

/** dialog.showErrorBox, or a log line in background test mode. */
function errorBox(title, text) {
  if (BACKGROUND) console.error(`[background] ${title}: ${text}`);
  else dialog.showErrorBox(title, text);
}

function insideRenders(target) {
  const root = path.resolve(rendersRoot);
  const resolved = path.resolve(String(target));
  return resolved === root || resolved.startsWith(root + path.sep);
}

function lastSaveDir() {
  const dir = readState().lastSaveDir;
  return typeof dir === "string" && fs.existsSync(dir) ? dir : app.getPath("downloads");
}

function sendCommand(command) {
  // Editor commands do nothing on the Home page.
  if (!onEditorPage()) return;
  if (mainWindow && rendererReady) mainWindow.webContents.send("ring-fitter:command", command);
  else pendingCommands.push(command);
}

function showWindow() {
  if (!mainWindow || BACKGROUND) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---------------------------------------------------------------------------
// Local page server (production)

function serveFile(response, file, status = 200) {
  const type = MIME_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const hashed = file.includes(`${path.sep}assets${path.sep}`);
  response.writeHead(status, {
    "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
  });
  fs.createReadStream(file).pipe(response);
}

function startPageServer(distDir) {
  const root = path.resolve(distDir);
  const server = http.createServer((request, response) => {
    // Only this app's own address is served.
    const host = String(request.headers.host ?? "");
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/u.test(host)) {
      response.writeHead(403).end();
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    let pathname = "/";
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const file = path.resolve(path.join(root, pathname));
    if (file !== root && !file.startsWith(root + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    fs.stat(file, (error, stats) => {
      if (!error && stats.isFile()) {
        serveFile(response, file);
        return;
      }
      // A missing file with an extension is a real 404. Other paths are app routes.
      if (path.extname(pathname)) {
        response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
        return;
      }
      serveFile(response, path.join(root, "index.html"));
    });
  });
  const listen = (port) =>
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        resolve(server.address().port);
      });
    });
  return listen(UI_PORT).catch((error) => {
    if (error?.code !== "EADDRINUSE") throw error;
    console.warn(`Port ${UI_PORT} is busy. The saved workspace is not available in this session.`);
    return listen(0);
  });
}

// ---------------------------------------------------------------------------
// Photos from the menu, the Dock and "Open With"

function convertHeic(file) {
  return new Promise((resolve, reject) => {
    const out = path.join(os.tmpdir(), `ring-fitter-${Date.now()}.jpg`);
    execFile("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "95", file, "--out", out], (error) => {
      if (error) {
        reject(error);
        return;
      }
      fs.readFile(out, (readError, bytes) => {
        fs.rm(out, { force: true }, () => {});
        if (readError) reject(readError);
        else resolve(bytes);
      });
    });
  });
}

/** Reads a photo file as bytes. HEIC becomes JPEG. */
async function readPhotoFile(file) {
  const extension = path.extname(file).slice(1).toLowerCase();
  if (!PHOTO_TYPES.includes(extension)) {
    throw new Error("This file type is not a photo that RingHer can open.");
  }
  if (extension === "heic") {
    return { bytes: await convertHeic(file), mimeType: "image/jpeg", name: `${path.basename(file, path.extname(file))}.jpg` };
  }
  const mimeType = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : "image/jpeg";
  return { bytes: await fs.promises.readFile(file), mimeType, name: path.basename(file) };
}

// ---------------------------------------------------------------------------
// Pages and projects

function homeUrl() {
  return `${uiOrigin}/home/index.html`;
}

/** finish: a Render all finishes step renders the project with this finish. */
function editorUrl(id, render = false, finish = "") {
  const variant = render && isFinish(finish) ? `&finish=${finish}` : "";
  return `${uiOrigin}/?project=${encodeURIComponent(id)}${render ? "&render=1" : ""}${variant}`;
}

/** The finish override of a page (a Render all finishes step), or "" for a normal page. */
function pageFinish(contents) {
  try {
    const params = new URL(contents.getURL()).searchParams;
    const finish = params.get("finish") ?? "";
    return params.get("render") === "1" && isFinish(finish) ? finish : "";
  } catch {
    return "";
  }
}

/** loadURL rejects with ERR_ABORTED when a newer navigation replaces it. That is normal here. */
function loadPage(url) {
  if (!mainWindow) return;
  mainWindow.loadURL(url).catch(() => {});
}

function onEditorPage() {
  if (!mainWindow) return false;
  try {
    return new URL(mainWindow.webContents.getURL()).pathname === "/";
  } catch {
    return false;
  }
}

function goHome() {
  if (!mainWindow) return;
  // A user step to Home ends a Render all run.
  if (renderRun) stopRenderAll("You went to Home.");
  showWindow();
  loadPage(homeUrl());
}

function openProjectWindow(id) {
  if (!mainWindow) return;
  if (renderRun) stopRenderAll("You opened a project.");
  showWindow();
  loadPage(editorUrl(id));
}

/** Makes one project for each photo. One photo opens in the editor at once. */
async function createProjects(files) {
  const ids = [];
  for (const file of files) {
    try {
      const photo = await readPhotoFile(file);
      ids.push(await projects.create(photo));
      app.addRecentDocument(file);
    } catch (error) {
      errorBox("The photo did not open", `${file}\n\n${error?.message ?? error}`);
    }
  }
  if (ids.length === 1) openProjectWindow(ids[0]);
  else if (ids.length > 1 && onEditorPage()) goHome();
  return ids;
}

async function openPhotoPath(file) {
  await createProjects([file]);
}

async function chooseAndOpenPhoto() {
  const options = {
    filters: [{ extensions: PHOTO_TYPES, name: "Photos" }],
    properties: ["openFile", "multiSelections"],
    title: "New Project from Photo",
  };
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  if (result.canceled) return [];
  return createProjects(result.filePaths);
}

function photoPathsFromArgv(argv) {
  return argv.slice(1).filter((value) => {
    if (value.startsWith("-")) return false;
    return PHOTO_TYPES.includes(path.extname(value).slice(1).toLowerCase()) && fs.existsSync(value);
  });
}

// ---------------------------------------------------------------------------
// Blender check

function blenderMissing() {
  return !fs.existsSync(BLENDER_PATH);
}

function showBlenderDialog() {
  const options = {
    buttons: ["OK", "Open Blender Download Page"],
    cancelId: 0,
    defaultId: 0,
    detail:
      "The final render uses Blender. RingHer looks for it at /Applications/Blender.app.\n\n" +
      "Install Blender in the Applications folder, then select Final Render again. " +
      "The live preview and the PNG export work without Blender.",
    message: "Blender is not installed",
    type: "warning",
  };
  if (BACKGROUND) {
    console.error(`[background] ${options.message}`);
    return;
  }
  const done = mainWindow ? dialog.showMessageBox(mainWindow, options) : dialog.showMessageBox(options);
  void done.then((result) => {
    if (result.response === 1) void shell.openExternal("https://www.blender.org/download/");
  });
}

function requestFinalRender() {
  // During Render all the queue starts each render. Never start a second one.
  if (renderRun) return;
  if (blenderMissing()) {
    showBlenderDialog();
    return;
  }
  sendCommand({ type: "final-render" });
}

// ---------------------------------------------------------------------------
// Render all: one final render for each project, one after another.
// Main owns the queue. For each project it loads the editor with
// ?project=<id>&render=1. The editor claims the step, presses Final render
// and reports the result.
// Render all finishes uses the same queue: one project, one step for each
// finish. A step with a finish loads ?project=<id>&render=1&finish=<finish>;
// main gives that page the project with the finish override and does not
// save that page, so the project stays as it was.

/** Time limit for one project of one ring (load, render, save). Each further ring adds its share. */
const STEP_TIMEOUT_MS = 10 * 60 * 1000;
/** Time limit to wait until the backend has no running render (a render of up to 6 rings can run). */
const IDLE_TIMEOUT_MS = jobTimeLimitMs(6, 6 * 60 * 1000);

/** The number of rings in the project photo (1 to 6). rings.doc counts only for the same photo. */
function projectRingCount(project) {
  const doc = project?.values?.["rings.doc"];
  if (!doc || doc.photo !== project?.photoName || !Array.isArray(doc.rings)) return 1;
  return Math.min(6, Math.max(1, doc.rings.length));
}

/**
 * The run in progress, or null.
 * { kind: "projects" | "finishes", queue: [{ key, id, name, finish? }], index, total, results: [],
 *   current: { key, id, name, finish?, startedAt, claimed } | null, timer, startedAt,
 *   finishes?: { id, dir, returnTo: "editor" | "home", files: { [finish]: path } } }
 */
let renderRun = null;
/** The summary of the last run, for Home: { finishedAt, stopped, stopReason, rendered, skipped, failed, notRun, items }. */
let lastRenderSummary = null;

function isPoint(value) {
  return Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === "number" && Number.isFinite(n));
}

function marksComplete(marks) {
  return Boolean(marks) && isPoint(marks.base) && isPoint(marks.joint) && isPoint(marks.thumb);
}

/**
 * Why a project can not render now, or "" when it can. Same rule as the editor (ring-state.ts toFingerMarks):
 * the flat marks (the active ring) or any ring of `rings.doc` for this photo (ring-list.ts) is complete.
 */
function renderBlocker(project) {
  const values = project?.values;
  if (marksComplete(values?.["finger.marks"]?.[project?.photoName])) return "";
  const doc = values?.["rings.doc"];
  if (doc && doc.photo === project?.photoName && Array.isArray(doc.rings)) {
    // The flat marks are the truth for the active ring; its entry in the list can be stale.
    if (doc.rings.some((ring) => ring?.id !== doc.active && marksComplete(ring?.marks))) return "";
  }
  return "The finger marks are not complete.";
}

async function backendBusy() {
  try {
    const response = await fetch(`${backendUrl}/api/health`);
    const body = await response.json();
    return body?.busy === true;
  } catch {
    return false;
  }
}

async function waitBackendIdle(run) {
  const deadline = Date.now() + IDLE_TIMEOUT_MS;
  while (await backendBusy()) {
    if (renderRun !== run || Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return renderRun === run;
}

function setRunMenu(running) {
  const menu = Menu.getApplicationMenu();
  const stop = menu?.getMenuItemById("stop-render-all");
  const start = menu?.getMenuItemById("render-all");
  if (stop) stop.enabled = running;
  if (start) start.enabled = !running;
}

function showRunProgress(run) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const step = Math.min(run.index + 1, run.total);
  const name = run.current?.name ? `: ${run.current.name}` : "";
  mainWindow.setTitle(`Rendering ${step} of ${run.total}${name} - ${APP_NAME}`);
  if (!BACKGROUND) mainWindow.setProgressBar(Math.max(0.02, run.index / run.total));
}

function publicRunState() {
  const run = renderRun;
  return {
    current: run?.current ? { finish: run.current.finish, id: run.current.id, name: run.current.name } : null,
    index: run ? run.index : 0,
    kind: run ? run.kind : null,
    running: !!run,
    summary: lastRenderSummary,
    total: run ? run.total : 0,
  };
}

function endRenderRun({ stopped = false, stopReason = "", goHomePage = true } = {}) {
  const run = renderRun;
  if (!run) return;
  clearTimeout(run.timer);
  renderRun = null;
  const items = [...run.results];
  const notRun = [];
  for (let i = run.index; i < run.queue.length; i += 1) {
    const entry = run.queue[i];
    // One project has several steps in Render all finishes, so the step key is the identity.
    if (items.some((item) => (item.key ?? item.id) === entry.key)) continue;
    const inFlight = run.current?.key === entry.key && run.current.claimed;
    notRun.push(entry.name);
    items.push({
      finish: entry.finish,
      id: entry.id,
      key: entry.key,
      name: entry.name,
      reason: inFlight ? "Stopped during the render. The render finishes in the background." : "Not rendered: the run stopped.",
      status: "stopped",
    });
  }
  const count = (status) => items.filter((item) => item.status === status).length;
  const summary = {
    failed: count("failed"),
    finishedAt: new Date().toISOString(),
    folder: run.finishes ? run.finishes.dir : undefined,
    items,
    kind: run.kind,
    notRun: notRun.length,
    rendered: count("rendered"),
    seconds: Math.round((Date.now() - run.startedAt) / 1000),
    skipped: count("skipped"),
    stopReason,
    stopped,
  };
  lastRenderSummary = summary;
  setRunMenu(false);
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!BACKGROUND) mainWindow.setProgressBar(-1);
    mainWindow.setTitle(APP_NAME);
    if (goHomePage) {
      showWindow();
      // Render all finishes from the editor goes back to that project, as it was.
      loadPage(run.finishes?.returnTo === "editor" ? editorUrl(run.finishes.id) : homeUrl());
    }
  }
  if (run.finishes) void finishFinishesRun(run, summary);
}

/**
 * Render all finishes, after the last step: draws contact_sheet.png from the
 * results that exist, then shows the folder in Finder. A sheet error is a
 * quiet line in the summary.
 */
async function finishFinishesRun(run, summary) {
  const { dir, files } = run.finishes;
  if (!Object.keys(files).length) return;
  try {
    await buildContactSheet(path.join(dir, CONTACT_SHEET_FILE), files);
  } catch (error) {
    summary.items.push({ name: "Contact sheet", reason: String(error?.message ?? error).slice(0, 400), status: "failed" });
    summary.failed += 1;
  }
  if (fs.existsSync(dir)) await openInFinder(dir);
}

/**
 * Draws the 2x2 contact sheet: each finish image with its name below, on a
 * dark neutral background. Electron decodes and scales the PNG files
 * (nativeImage); a hidden window draws the grid and the text on a canvas.
 * A finish without a result gets an empty cell with "Not rendered".
 */
async function buildContactSheet(target, files) {
  const first = FINISH_VARIANTS.map((item) => files[item.value]).find(Boolean);
  const size = nativeImage.createFromPath(first).getSize();
  if (!size.width || !size.height) throw new Error("The render image did not open.");
  const layout = contactSheetLayout({ count: FINISH_VARIANTS.length, sourceHeight: size.height, sourceWidth: size.width });
  const cells = FINISH_VARIANTS.map((item, index) => {
    const file = files[item.value];
    const image = file ? nativeImage.createFromPath(file) : null;
    const src =
      image && !image.isEmpty()
        ? image.resize({ height: layout.cellHeight, quality: "best", width: layout.cellWidth }).toDataURL()
        : null;
    return { ...layout.cells[index], label: finishLabel(item.value), src };
  });
  const sheet = new BrowserWindow({
    height: 200,
    show: false,
    webPreferences: { contextIsolation: true, javascript: true, nodeIntegration: false, sandbox: true },
    width: 200,
  });
  try {
    await sheet.loadURL("data:text/html;charset=utf-8,<!doctype html><title>sheet</title>");
    const script = `(async () => {
      const layout = ${JSON.stringify({ fontSize: layout.fontSize, height: layout.height, width: layout.width })};
      const cells = ${JSON.stringify(cells)};
      const canvas = document.createElement("canvas");
      canvas.width = layout.width;
      canvas.height = layout.height;
      const context = canvas.getContext("2d");
      context.fillStyle = "#161616";
      context.fillRect(0, 0, layout.width, layout.height);
      context.textAlign = "center";
      context.textBaseline = "alphabetic";
      for (const cell of cells) {
        if (cell.src) {
          const image = new Image();
          image.src = cell.src;
          await image.decode();
          context.drawImage(image, cell.x, cell.y, cell.width, cell.height);
        } else {
          context.fillStyle = "#222222";
          context.fillRect(cell.x, cell.y, cell.width, cell.height);
          context.fillStyle = "#6f6f6f";
          context.font = "500 " + layout.fontSize + "px -apple-system, 'Helvetica Neue', sans-serif";
          context.fillText("Not rendered", cell.x + cell.width / 2, cell.y + cell.height / 2);
        }
        context.fillStyle = "#cfcfcf";
        context.font = "500 " + layout.fontSize + "px -apple-system, 'Helvetica Neue', sans-serif";
        context.fillText(cell.label, cell.labelX, cell.labelY);
      }
      return canvas.toDataURL("image/png");
    })()`;
    const dataUrl = await sheet.webContents.executeJavaScript(script, true);
    const match = /^data:image\/png;base64,(.+)$/su.exec(String(dataUrl));
    if (!match) throw new Error("The contact sheet was not drawn.");
    await fs.promises.writeFile(target, Buffer.from(match[1], "base64"));
  } finally {
    if (!sheet.isDestroyed()) sheet.destroy();
  }
  return target;
}

function stopRenderAll(reason = "You stopped it.") {
  if (!renderRun) return false;
  // The page that asked for the stop goes Home here, unless a user step already goes somewhere.
  const goHomePage = reason === "You stopped it.";
  endRenderRun({ goHomePage, stopReason: reason, stopped: true });
  return true;
}

async function runNextStep(run) {
  if (renderRun !== run) return;
  if (run.index >= run.queue.length) {
    endRenderRun();
    return;
  }
  const entry = run.queue[run.index];
  run.current = { claimed: false, finish: entry.finish, id: entry.id, key: entry.key, name: entry.name, startedAt: Date.now() };
  showRunProgress(run);
  // Never start a render while another one runs (for example one left after a Stop).
  if (!(await waitBackendIdle(run))) {
    if (renderRun === run) finishStep(run, entry.id, { reason: "An earlier render did not end in time.", status: "failed" });
    return;
  }
  // The project can change after the run started. Check it again.
  let rings = 1;
  try {
    const { project } = await projects.load(entry.id);
    rings = projectRingCount(project);
    const blocker = renderBlocker(project);
    if (blocker) {
      finishStep(run, entry.id, { reason: blocker, status: "skipped" });
      return;
    }
  } catch {
    finishStep(run, entry.id, { reason: "The project was not found.", status: "failed" });
    return;
  }
  if (renderRun !== run) return;
  run.current.startedAt = Date.now();
  clearTimeout(run.timer);
  const limitMs = jobTimeLimitMs(rings, STEP_TIMEOUT_MS);
  run.timer = setTimeout(() => {
    finishStep(run, entry.id, { reason: `The render did not end in ${Math.round(limitMs / 60000)} minutes.`, status: "failed" });
  }, limitMs);
  showWindow();
  loadPage(editorUrl(entry.id, true, entry.finish));
}

/** Records the result of the current step, then starts the next one. */
function finishStep(run, id, report) {
  if (renderRun !== run || run.current?.id !== id) return false;
  clearTimeout(run.timer);
  let status = ["rendered", "skipped", "failed"].includes(report?.status) ? report.status : "failed";
  let reason = typeof report?.reason === "string" ? report.reason.slice(0, 400) : undefined;
  let finalPath = typeof report?.finalPath === "string" ? report.finalPath : undefined;
  const finish = run.current.finish;
  if (run.finishes && finish && status === "rendered") {
    // Render all finishes: keep a copy of the result as <finish>.png in the run folder.
    try {
      if (!finalPath || !insideRenders(finalPath) || !fs.existsSync(finalPath)) throw new Error("The render file was not found.");
      const target = path.join(run.finishes.dir, finishFileName(finish));
      fs.mkdirSync(run.finishes.dir, { recursive: true });
      fs.copyFileSync(finalPath, target);
      run.finishes.files[finish] = target;
      finalPath = target;
    } catch (error) {
      status = "failed";
      reason = `The result was not copied: ${error?.message ?? error}`;
    }
  }
  run.results.push({
    finalPath,
    finish,
    id,
    key: run.current.key,
    name: run.current.name,
    reason,
    renderSeconds: Number.isFinite(report?.seconds) ? report.seconds : undefined,
    seconds: Math.round((Date.now() - run.current.startedAt) / 1000),
    status,
  });
  run.index += 1;
  run.current = null;
  void runNextStep(run);
  return true;
}

/**
 * Starts Render all. ids = the projects to render (all projects when empty).
 * Projects without complete finger marks are skipped at once.
 */
async function startRenderAll(ids) {
  if (renderRun) return { message: "Render all is running.", started: false };
  if (blenderMissing()) {
    showBlenderDialog();
    return { message: "Blender is not installed.", reason: "blender", started: false };
  }
  if (await backendBusy()) {
    return { message: "A final render is running. Wait until it ends, then try again.", started: false };
  }
  const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
  const list = (await projects.list()).filter((summary) => !wanted || wanted.has(summary.id));
  // Oldest first, so the order is the same as the order of work.
  list.reverse();
  const run = { current: null, index: 0, kind: "projects", queue: [], results: [], startedAt: Date.now(), timer: null, total: 0 };
  for (const summary of list) {
    const name = summary.name || summary.photoName || "Untitled";
    let blocker = "";
    try {
      blocker = renderBlocker((await projects.load(summary.id)).project);
    } catch {
      blocker = "The project was not found.";
    }
    if (blocker) run.results.push({ id: summary.id, key: summary.id, name, reason: blocker, status: "skipped" });
    else run.queue.push({ id: summary.id, key: summary.id, name });
  }
  run.total = run.queue.length;
  renderRun = run;
  setRunMenu(true);
  if (!run.queue.length) {
    endRenderRun();
    return { rendering: 0, skipped: run.results.length, started: false, summary: lastRenderSummary };
  }
  void runNextStep(run);
  return { rendering: run.queue.length, skipped: run.results.length, started: true };
}

/**
 * Starts Render all finishes for one project: one final render for each
 * finish, all other values unchanged. returnTo: the page to show at the end.
 * The results go to <rendersRoot>/<photo>/<timestamp>_finishes/.
 */
async function startRenderFinishes(id, returnTo) {
  if (renderRun) return { message: "Render all is running.", started: false };
  if (blenderMissing()) {
    showBlenderDialog();
    return { message: "Blender is not installed.", reason: "blender", started: false };
  }
  if (await backendBusy()) {
    return { message: "A final render is running. Wait until it ends, then try again.", started: false };
  }
  let project;
  try {
    project = (await projects.load(String(id))).project;
  } catch {
    return { message: "The project was not found.", started: false };
  }
  const name = project.name || project.photoName || "Untitled";
  const dir = path.join(rendersRoot, safeName(project.photoName), finishFolderName(timestamp()));
  const run = {
    current: null,
    finishes: { dir, files: {}, id: project.id, returnTo: returnTo === "editor" ? "editor" : "home" },
    index: 0,
    kind: "finishes",
    queue: [],
    results: [],
    startedAt: Date.now(),
    timer: null,
    total: 0,
  };
  const blocker = renderBlocker(project);
  for (const item of FINISH_VARIANTS) {
    const entry = { finish: item.value, id: project.id, key: `${project.id}:${item.value}`, name: `${name} (${item.label})` };
    if (blocker) run.results.push({ ...entry, reason: blocker, status: "skipped" });
    else run.queue.push(entry);
  }
  run.total = run.queue.length;
  renderRun = run;
  setRunMenu(true);
  if (!run.queue.length) {
    endRenderRun({ goHomePage: false });
    return { rendering: 0, skipped: run.results.length, started: false, summary: lastRenderSummary };
  }
  void runNextStep(run);
  return { folder: dir, rendering: run.queue.length, skipped: run.results.length, started: true };
}

// ---------------------------------------------------------------------------
// Menus

function buildMenu() {
  const template = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        { accelerator: "CmdOrCtrl+Shift+H", click: goHome, id: "home", label: "Home" },
        { type: "separator" },
        { accelerator: "CmdOrCtrl+N", click: () => void chooseAndOpenPhoto(), id: "new-project", label: "New Project from Photo..." },
        { role: "recentDocuments", submenu: [{ role: "clearRecentDocuments" }] },
        { type: "separator" },
        {
          accelerator: "CmdOrCtrl+E",
          click: () => sendCommand({ type: "export-png" }),
          id: "export-png",
          label: "Export PNG...",
        },
        { accelerator: "CmdOrCtrl+R", click: requestFinalRender, id: "final-render", label: "Final Render" },
        { click: () => void startRenderAll([]), id: "render-all", label: "Render All Projects" },
        { click: () => stopRenderAll(), enabled: false, id: "stop-render-all", label: "Stop Render All" },
        { type: "separator" },
        {
          click: () => {
            fs.mkdirSync(rendersRoot, { recursive: true });
            void openInFinder(rendersRoot);
          },
          id: "show-renders",
          label: "Show Renders in Finder",
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    {
      // The standard Edit items (as role "editMenu" on macOS) plus Duplicate Ring.
      // The editor gets Cmd+D first and stops it; the menu item sends the same command when the page does not.
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          accelerator: "CmdOrCtrl+D",
          click: () => sendCommand({ type: "duplicate-ring" }),
          id: "duplicate-ring",
          label: "Duplicate Ring",
        },
        { type: "separator" },
        {
          label: "Substitutions",
          submenu: [
            { role: "showSubstitutions" },
            { type: "separator" },
            { role: "toggleSmartQuotes" },
            { role: "toggleSmartDashes" },
            { role: "toggleTextReplacement" },
          ],
        },
        { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] },
      ],
    },
    {
      // No Reload items: Cmd+R is Final Render.
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "toggleDevTools" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------------------------------------------------------------------------
// Window

function restoredBounds() {
  const saved = readState().bounds;
  const fallback = { height: 900, width: 1440 };
  if (!saved || !(saved.width >= 800) || !(saved.height >= 560)) return fallback;
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return (
      saved.x < area.x + area.width - 80 &&
      saved.x + saved.width > area.x + 80 &&
      saved.y >= area.y - 10 &&
      saved.y < area.y + area.height - 80
    );
  });
  return visible ? saved : { height: saved.height, width: saved.width };
}

function createWindow(pageUrl) {
  const state = readState();
  mainWindow = new BrowserWindow({
    ...restoredBounds(),
    backgroundColor: "#0f0f0f",
    minHeight: 560,
    minWidth: 800,
    show: false,
    title: APP_NAME,
    titleBarStyle: "hiddenInset",
    // Background test mode: the hidden window keeps painting and its timers run at full speed.
    ...(BACKGROUND ? { paintWhenInitiallyHidden: true } : {}),
    webPreferences: {
      ...(BACKGROUND ? { backgroundThrottling: false } : {}),
      additionalArguments: [`--ring-fitter-backend=${backendUrl}`],
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(here, "preload.cjs"),
      sandbox: true,
      spellcheck: false,
    },
  });
  if (state.maximized && !BACKGROUND) mainWindow.maximize();

  let saveTimer = null;
  const saveBounds = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || BACKGROUND) return;
      writeState({ bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
    }, 400);
  };
  mainWindow.on("resize", saveBounds);
  mainWindow.on("move", saveBounds);
  mainWindow.on("close", () => {
    clearTimeout(saveTimer);
    // A test run in the background never changes the saved window place.
    if (!BACKGROUND) writeState({ bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() });
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
    rendererReady = false;
    if (renderRun) endRenderRun({ goHomePage: false, stopReason: "The window closed.", stopped: true });
  });
  // During Render all the window title shows the progress, not the page title.
  mainWindow.on("page-title-updated", (event, title) => {
    if (renderRun) event.preventDefault();
    else if (title === BOOTSTRAP_TITLE) {
      event.preventDefault();
      mainWindow?.setTitle(APP_NAME);
    }
  });
  if (!BACKGROUND) mainWindow.once("ready-to-show", () => mainWindow?.show());

  const contents = mainWindow.webContents;
  contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) rendererReady = false;
  });
  // Escape stops Render all, also between two page loads.
  contents.on("before-input-event", (event, input) => {
    if (renderRun && input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      stopRenderAll();
    }
  });
  contents.on("dom-ready", () => {
    // A thin strip at the top moves the window. It ends before the Controls panel.
    void contents.insertCSS(
      "body::before{content:'';position:fixed;top:0;left:0;right:400px;height:28px;z-index:2147483647;-webkit-app-region:drag;}",
    );
  });
  // The window stays on the app page. Other links open in the browser.
  contents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== uiOrigin) {
      event.preventDefault();
      if (/^https?:/u.test(url)) void shell.openExternal(url);
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/u.test(url) && new URL(url).origin !== uiOrigin) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return;
    errorBox(
      "RingHer did not load",
      DEV_URL
        ? `The dev server at ${DEV_URL} does not answer (${description}). Start it with npm run dev.`
        : `${description} (${url})`,
    );
  });
  void mainWindow.loadURL(pageUrl);
}

// ---------------------------------------------------------------------------
// Bridge calls from the page (see preload.cjs and src/ring/host.ts)

function fromWindow(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Not allowed.");
}

function registerProjectBridge() {
  const handle = (name, fn) =>
    ipcMain.handle(`ring-fitter:${name}`, async (event, ...args) => {
      fromWindow(event);
      return fn(...args);
    });
  handle("list-projects", () => projects.list());
  handle("new-project-dialog", () => chooseAndOpenPhoto());
  handle("new-project-from-paths", (paths) =>
    createProjects((Array.isArray(paths) ? paths : []).map(String).filter((file) => fs.existsSync(file))),
  );
  handle("open-project", (id) => openProjectWindow(String(id)));
  handle("rename-project", (id, name) => projects.rename(id, name));
  handle("duplicate-project", (id) => projects.duplicate(id));
  handle("delete-project", async (id) => {
    await shell.trashItem(projects.dir(id));
  });
  handle("show-project-in-finder", (id) => {
    showInFinder(path.join(projects.dir(id), "project.json"));
  });
  handle("go-home", () => goHome());
  // Render all
  handle("render-all", (ids) => startRenderAll(Array.isArray(ids) ? ids : []));
  // Render all finishes: from the editor the run goes back to the project at the end; from Home it goes Home.
  handle("render-finishes", (id) => startRenderFinishes(String(id), onEditorPage() ? "editor" : "home"));
  handle("stop-render-all", () => stopRenderAll());
  handle("render-all-status", () => publicRunState());
  handle("claim-render-step", (id) => {
    const run = renderRun;
    const current = run?.current;
    if (!run || !current || current.id !== String(id)) return null;
    if (current.claimed) {
      // The page loaded again during the step (for example a dev reload). Do not press twice.
      finishStep(run, current.id, { reason: "The page loaded again during the render.", status: "failed" });
      return null;
    }
    current.claimed = true;
    return { finish: current.finish ?? null, id: current.id, index: run.index, name: current.name, total: run.total };
  });
  handle("report-render-step", (id, report) => {
    const run = renderRun;
    if (!run) return false;
    // A Render all finishes report names its finish. A late report of an earlier step does not count.
    if (typeof report?.finish === "string" && report.finish !== (run.current?.finish ?? "")) return false;
    return finishStep(run, String(id), report ?? {});
  });
  ipcMain.handle("ring-fitter:load-project", async (event, id) => {
    fromWindow(event);
    let data;
    try {
      data = await projects.load(id);
    } catch {
      return null;
    }
    // A Render all finishes step gets the project with its finish. Nothing is written.
    const finish = pageFinish(event.sender);
    if (!finish) return data;
    return { ...data, project: { ...data.project, values: { ...data.project.values, "look.finish": finish } } };
  });
  ipcMain.handle("ring-fitter:save-project", (event, id, patch) => {
    fromWindow(event);
    // A Render all finishes step never saves: the project keeps its own finish and final result.
    if (pageFinish(event.sender)) return null;
    return projects.save(id, patch ?? {});
  });
}

// Screens library

/** Adds image files to the screens library, tells the page, and shows the files that did not open. */
async function addScreens(files) {
  const { ids, failed } = await screens.add(files);
  if (failed.length > 0) {
    const lines = failed.map((item) => `${path.basename(item.file)}: ${item.reason}`).join("\n");
    if (BACKGROUND) console.error(`[background] images not added: ${lines}`);
    else if (mainWindow) {
      void dialog.showMessageBox(mainWindow, {
        detail: lines,
        message: failed.length === 1 ? "One image was not added" : `${failed.length} images were not added`,
        type: "warning",
      });
    }
  }
  if (ids.length > 0) sendCommand({ type: "screens-changed" });
  return ids;
}

function registerScreenBridge() {
  const handle = (name, fn) =>
    ipcMain.handle(`ring-fitter:${name}`, async (event, ...args) => {
      fromWindow(event);
      return fn(...args);
    });
  handle("list-screens", () => screens.list());
  handle("add-screens-dialog", async () => {
    const options = {
      filters: [{ extensions: SCREEN_FILE_TYPES, name: "Images" }],
      properties: ["openFile", "multiSelections"],
      title: "Add Screens",
    };
    const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
    if (result.canceled) return [];
    return addScreens(result.filePaths);
  });
  handle("add-screens-from-paths", (paths) =>
    addScreens(
      (Array.isArray(paths) ? paths : [])
        .map(String)
        .filter((file) => SCREEN_FILE_TYPES.includes(path.extname(file).slice(1).toLowerCase()) && fs.existsSync(file)),
    ),
  );
  handle("rename-screen", async (id, name) => {
    await screens.rename(id, name);
    sendCommand({ type: "screens-changed" });
  });
  handle("remove-screen", async (id) => {
    await screens.remove(id);
    sendCommand({ type: "screens-changed" });
  });
  handle("get-screen-image", (id) => screens.getImage(id));
}

function registerBridge() {
  registerProjectBridge();
  registerScreenBridge();
  ipcMain.on("ring-fitter:ready", (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    rendererReady = true;
    for (const command of pendingCommands.splice(0)) event.sender.send("ring-fitter:command", command);
  });

  ipcMain.handle("ring-fitter:save-render-file", async (_event, sourcePath, suggestedName) => {
    const source = path.resolve(String(sourcePath));
    if (!insideRenders(source) || !fs.existsSync(source)) {
      throw new Error("The render file was not found in the renders folder.");
    }
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(lastSaveDir(), path.basename(String(suggestedName || path.basename(source)))),
      filters: [{ extensions: ["png"], name: "PNG image" }],
      title: "Save Final Render",
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.copyFile(source, result.filePath);
    writeState({ lastSaveDir: path.dirname(result.filePath) });
    return result.filePath;
  });

  ipcMain.handle("ring-fitter:save-bytes", async (_event, bytes, suggestedName) => {
    const name = path.basename(String(suggestedName || "ring-fitter.png"));
    const extension = path.extname(name).slice(1).toLowerCase() || "png";
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(lastSaveDir(), name),
      filters: [{ extensions: [extension], name: `${extension.toUpperCase()} file` }],
      title: "Save",
    });
    if (result.canceled || !result.filePath) return null;
    await fs.promises.writeFile(result.filePath, Buffer.from(bytes));
    writeState({ lastSaveDir: path.dirname(result.filePath) });
    return result.filePath;
  });

  ipcMain.handle("ring-fitter:show-in-finder", async (_event, target) => {
    const resolved = path.resolve(String(target));
    if (!insideRenders(resolved) || !fs.existsSync(resolved)) {
      throw new Error("This folder is not in the renders folder.");
    }
    if (fs.statSync(resolved).isDirectory()) {
      const problem = await openInFinder(resolved);
      if (problem) throw new Error(problem);
    } else {
      showInFinder(resolved);
    }
  });
}

// ---------------------------------------------------------------------------
// Start

async function start() {
  fs.mkdirSync(rendersRoot, { recursive: true });

  let pageUrl = DEV_URL;
  if (pageUrl) {
    uiOrigin = new URL(pageUrl).origin;
  } else {
    const distDir = path.join(appRoot, "dist");
    if (!fs.existsSync(path.join(distDir, "index.html"))) {
      errorBox(APP_NAME, "The built page is missing. Run npm run app:build, or npm run app:dev.");
      app.quit();
      return;
    }
    const port = await startPageServer(distDir);
    uiOrigin = `http://127.0.0.1:${port}`;
    pageUrl = `${uiOrigin}/`;
  }

  backend = createRenderBackend({
    allowOrigin: (origin) => origin === uiOrigin,
    pipelineDir,
    rendersRoot,
  });
  backendUrl = `http://127.0.0.1:${await backend.listen(0)}`;

  // One request listener for the session (Electron keeps only one):
  // - The app works offline: a request to any host that is not this Mac is cancelled.
  //   MediaPipe (hand detection) always sends a usage log to Google; this stops it.
  // - A final render that starts from the page also gets the native Blender message.
  const jobsUrl = `${backendUrl}/api/jobs`;
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] }, (details, callback) => {
    if (!isLocalUrl(details.url)) {
      callback({ cancel: true });
      return;
    }
    if (details.method === "POST" && details.url === jobsUrl && blenderMissing()) showBlenderDialog();
    callback({});
  });

  projects = createProjectStore({ rendersRoot });
  screens = createScreenStore({ rendersRoot, trash: (file) => shell.trashItem(file) });
  registerBridge();
  buildMenu();
  createWindow(homeUrl());

  if (blenderMissing() && !readState().blenderNoticeShown) {
    writeState({ blenderNoticeShown: true });
    mainWindow.once("ready-to-show", showBlenderDialog);
  }

  for (const file of [...pendingFiles.splice(0), ...photoPathsFromArgv(process.argv)]) void openPhotoPath(file);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Dock drop and "Open With". This can come before the app is ready.
  app.on("open-file", (event, file) => {
    event.preventDefault();
    if (app.isReady() && backendUrl) void openPhotoPath(file);
    else pendingFiles.push(file);
  });
  app.on("second-instance", (_event, argv) => {
    showWindow();
    for (const file of photoPathsFromArgv(argv)) void openPhotoPath(file);
  });
  app.on("window-all-closed", () => app.quit());
  app.whenReady().then(start, (error) => {
    errorBox(`${APP_NAME} did not start`, String(error?.stack ?? error));
    app.quit();
  });
}
