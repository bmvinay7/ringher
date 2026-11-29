// RingHer final render backend.
// A local HTTP server (127.0.0.1 only) that runs the proven Blender pipeline:
// passes beauty, shadowA, shadowB, uv with headless Blender, then composite.py,
// then the optional AI metal pass (an outside image edit plus shape lock).
// The AI metal pass is OFF by default and never needed for a render. It runs
// only when RINGHER_AI_METAL_PASS=1 is set and you supply your own tool,
// reference image and prompt (see AI_METAL_PASS below).
// It is used by `npm run studio` (web) and by the Electron main process.
// Rules: Blender runs headless (-b -P) only. Never --factory-startup, never
// read_factory_settings, never the user's open Blender session.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { readJobPoses, ringCentre, ringFolderName, ringLabel, ringOrder, ringProgress, ringStage } from "./multi-ring.mjs";

/** Blender: RINGHER_BLENDER, else the first /Applications/Blender*.app. */
function findBlender() {
  if (process.env.RINGHER_BLENDER) return process.env.RINGHER_BLENDER;
  const standard = "/Applications/Blender.app/Contents/MacOS/Blender";
  if (fs.existsSync(standard)) return standard;
  try {
    const app = fs.readdirSync("/Applications").filter((name) => /^Blender.*\.app$/u.test(name)).sort().pop();
    if (app) return path.join("/Applications", app, "Contents", "MacOS", "Blender");
  } catch {
    // no /Applications folder
  }
  return standard;
}
export const BLENDER_PATH = findBlender();

/**
 * Optional AI metal pass (off by default). Settings, all environment variables:
 *   RINGHER_AI_METAL_PASS=1       turns the pass on (the app switch "AI metal pass" must also be on)
 *   RINGHER_AI_METAL_CLI          a Codex-compatible CLI: `<cli> exec ... -i crop1024.png -i material_ref.png -`
 *                                 that writes raw_crop.png in its working folder
 *   RINGHER_AI_METAL_REF          your material reference image (PNG)
 *   RINGHER_AI_METAL_PROMPT       your prompt text file; "{FINISH}" is replaced by the finish words
 * Without all of them the pass is skipped with a note, and the Blender result is the final image.
 */
export const AI_METAL_PASS = {
  cli: process.env.RINGHER_AI_METAL_CLI ?? "",
  enabled: process.env.RINGHER_AI_METAL_PASS === "1",
  prompt: process.env.RINGHER_AI_METAL_PROMPT ?? "",
  reference: process.env.RINGHER_AI_METAL_REF ?? "",
};
const aiPassReady = () =>
  AI_METAL_PASS.enabled && [AI_METAL_PASS.cli, AI_METAL_PASS.prompt, AI_METAL_PASS.reference].every((file) => file && fs.existsSync(file));
const PASSES = ["beauty", "shadowA", "shadowB", "uv"];

/** Ring frame facts of the ring model (pipeline/assets/ring_frame.json, made by make_ring_local.py). */
function readRingFrame(assetsDir) {
  return JSON.parse(fs.readFileSync(path.join(assetsDir, "ring_frame.json"), "utf8"));
}

const FINISHES = {
  amber: { base: [0.95, 0.66, 0.36], rough: 0.13, words: "highly polished warm amber gold" },
  eclipse: { base: [0.05, 0.05, 0.055], rough: 0.17, words: "highly polished black steel" },
  mercury: { base: [0.93, 0.925, 0.915], rough: 0.11, words: "real highly polished, near mirror stainless steel" },
  slate: { base: [0.36, 0.37, 0.39], rough: 0.27, words: "dark grey slate titanium with a fine satin polish" },
};

/** Key light presets: direction from the ring to the light, camera space (+Y up, +Z to the camera). */
const KEY_LIGHTS = {
  auto: null,
  front: [0, 0.3, 1],
  "top-left": [-0.7, 0.8, 0.5],
  "top-right": [0.7, 0.8, 0.5],
};

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    let output = "";
    let child;
    try {
      child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env } });
    } catch (error) {
      resolve({ code: -1, output: String(error) });
      return;
    }
    const collect = (chunk) => {
      output += chunk.toString();
      if (output.length > 400_000) output = output.slice(-200_000);
      options.onOutput?.(output);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    if (options.input !== undefined) child.stdin.end(options.input);
    const timer = options.timeoutMs
      ? setTimeout(() => {
          output += "\nTimed out.";
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : null;
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      resolve({ code: -1, output: `${output}\n${error.message}` });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, output });
    });
  });
}

function tail(text, lines = 14) {
  return text.trim().split("\n").slice(-lines).join("\n");
}

let pythonPromise = null;
/** Finds a python3 that has numpy, OpenCV (with EXR), SciPy and Pillow. */
export function findPython(toolsScript) {
  pythonPromise ??= (async () => {
    const shell = await run("/bin/zsh", ["-lc", "command -v python3"], { timeoutMs: 8000 });
    const candidates = [
      process.env.RINGHER_PYTHON,
      shell.code === 0 ? shell.output.trim().split("\n").pop() : null,
      "/opt/homebrew/bin/python3",
      "/usr/local/bin/python3",
      "/usr/bin/python3",
    ].filter(Boolean);
    for (const candidate of [...new Set(candidates)]) {
      if (!fs.existsSync(candidate)) continue;
      const check = await run(candidate, [toolsScript, "check"], { timeoutMs: 30000 });
      if (check.code === 0 && check.output.includes("OK")) return candidate;
    }
    return null;
  })();
  return pythonPromise;
}

export function safeName(name) {
  return String(name).replace(/\.[^.]+$/u, "").replace(/[^a-zA-Z0-9._-]+/gu, "-").slice(0, 80) || "photo";
}

export function timestamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
const isVector = (value, length = 3) => Array.isArray(value) && value.length === length && value.every(isNumber);
const isArea = (value) =>
  value && isVector(value.dir) && isVector(value.color) && isNumber(value.dist) && isNumber(value.radiance) && isNumber(value.size) && value.size > 0;

/**
 * Reads pose.ring_fitter.look.derived (or pose.look.derived). Returns null for
 * an old pose file or a damaged look, then the template look is used.
 */
function readLook(pose) {
  const d = (pose?.ring_fitter?.look ?? pose?.look)?.derived;
  if (!d || !d.comp) return null;
  const ok =
    isArea(d.key) && isArea(d.rim) && isArea(d.fill) &&
    isVector(d.steel_base) && isVector(d.hdri_rot) && isVector(d.comp.black_level) &&
    [d.steel_rough, d.steel_aniso, d.steel_brush, d.glass_spec, d.glass_rough, d.plate_env, d.hdri_mix, d.sky_strength,
      d.comp.gain, d.comp.grain, d.comp.edge_blur, d.comp.shadow_strength, d.comp.shadow_reach_px].every(isNumber);
  return ok ? d : null;
}

const isCard = (value) => isArea(value) && (value.soft === undefined || isNumber(value.soft));

const isEdgeRing = (ring) =>
  Boolean(ring) && isVector(ring.color) && isVector(ring.key_dir) &&
  [ring.radiance, ring.base, ring.low_deg, ring.high_deg, ring.soft_deg, ring.key_power].every(isNumber) && ring.radiance > 0;

/**
 * Reads the version 2 parts of the look: the reflection environment of the
 * metal, the glass sheen and the highlight roll-off. Returns null for a
 * version 1 look, then the render is the old one.
 */
function readReflection(d) {
  const r = d?.refl;
  const g = d?.glass_sheen;
  if (!r || !g) return null;
  const ok =
    [r.plate_env, r.sky, r.hdri, r.gamma, r.plate_card, r.finger_proxy].every(isNumber) &&
    isCard(r.key_card) && isCard(r.rim_card) && isCard(r.fill_card) &&
    r.wash && isVector(r.wash.dir) && isVector(r.wash.color) &&
    [r.wash.radiance, r.wash.inner_deg, r.wash.outer_deg].every(isNumber) &&
    isVector(g.dir) && isVector(g.color) && isVector(g.ambient) &&
    [g.strength, g.edge, g.edge_start, g.inner_deg, g.outer_deg].every(isNumber);
  return ok ? { glass: g, refl: r } : null;
}

const SCREEN_EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const CUSTOM_SCREEN = /^custom:[a-z0-9-]{6,64}$/u;

/**
 * Screen of the pose (pose.ring_fitter.screen = { id, brightness, label }).
 * A built-in id is resolved in
 * pipeline/assets/ui/manifest.json; a library screen ("custom:<id>") uses the
 * image that came with the job (customFile). A file name from the pose is never
 * joined into a path. Returns null for "off", an unknown id, a missing image or
 * an old pose: the black glass of today.
 */
export function readScreen(pose, assetsDir, customFile = null) {
  const screen = pose?.ring_fitter?.screen;
  if (!screen || typeof screen.id !== "string" || screen.id === "off") return null;
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(assetsDir, "ui", "manifest.json"), "utf8"));
  } catch {
    return null;
  }
  let file = null;
  if (CUSTOM_SCREEN.test(screen.id)) {
    file = customFile && fs.existsSync(customFile) ? customFile : null;
  } else {
    const entry = manifest.screens?.find((item) => item.id === screen.id);
    if (entry) file = path.join(assetsDir, "ui", path.basename(entry.file));
  }
  if (!file || !fs.existsSync(file)) return null;
  const num = (value, fallback, lo, hi) => (isNumber(value) ? Math.min(hi, Math.max(lo, value)) : fallback);
  const label = screen.label ?? {};
  return {
    brightness: num(screen.brightness, 1, 0, 2),
    canvas_mm: manifest.canvas_mm,
    file,
    id: screen.id,
    label: {
      fit: label.fit === "fit" ? "fit" : "fill",
      offset_x: num(label.offset_x, 0, -1, 1),
      offset_y: num(label.offset_y, 0, -1, 1),
      rotation_deg: num(label.rotation_deg, 0, -180, 180),
      scale: num(label.scale, 1, 0.2, 3),
    },
    white_linear: manifest.white_linear ?? 0.8,
  };
}

/** Render parameters for one job, from the approved template. */
export function buildParams({ template, jobDir, assetsDir, pose, width, height, finish, keyLight, screenFile = null }) {
  const params = structuredClone(template.render_params);
  const frame = readRingFrame(assetsDir);
  const INNER_RADIUS_MM = frame.inner_diameter_mm / 2;
  const neckHalf = frame.band_half_width_mm + 0.6;
  const flare = frame.band_half_width_mm + 1.4;
  const solve = pose.solve;
  const size = Math.min(1.5, Math.max(0.4, solve.inner_over_finger ?? 0.85));
  // Ring size: the band inner radius of the chosen US size (older poses: the CAD size).
  const innerRadius = Number.isFinite(solve.ring_inner_diameter_mm) ? solve.ring_inner_diameter_mm / 2 : INNER_RADIUS_MM;
  const ringShift = Number.isFinite(solve.ring_shift_mm) ? solve.ring_shift_mm : 0;
  const fingerRadius = innerRadius / size; // from the measured finger width
  const neck = Math.min(innerRadius - 0.05, fingerRadius);
  const look = FINISHES[finish] ?? FINISHES.mercury;

  // Render border: the ring plus a margin for the contact shadow.
  const [cx, cy] = solve.projected.hole_centre;
  const half = Math.ceil(25 * solve.px_per_mm * 1.15 + 24);
  // Blender keeps the border as float32 fractions and truncates. Move each
  // edge outward to a pixel whose fraction does not fall below the pixel.
  const supersample = params.supersample ?? 4;
  const safeEdge = (value, limit, step, fraction) => {
    let edge = Math.min(limit, Math.max(0, value));
    for (let tries = 0; tries < 16 && edge > 0 && edge < limit; tries += 1) {
      const scaled = Math.fround(fraction(edge)) * limit * supersample;
      const frac = scaled - Math.floor(scaled);
      if (frac < 0.02) break;
      edge += step;
    }
    return Math.min(limit, Math.max(0, edge));
  };
  const border = [
    safeEdge(Math.round(cx) - half, width, -1, (x) => x / width),
    safeEdge(Math.round(cy) - half, height, -1, (y) => 1 - y / height),
    safeEdge(Math.round(cx) + half, width, 1, (x) => x / width),
    safeEdge(Math.round(cy) + half, height, 1, (y) => 1 - y / height),
  ];

  Object.assign(params, {
    border_px: border,
    cad_dir: assetsDir,
    hdri: path.join(assetsDir, "hdri", "studio_small_08_2k.hdr"),
    hdri_mix: 0.08,
    holdout_profile: [[-30, fingerRadius], [-flare, fingerRadius], [-neckHalf, neck], [neckHalf, neck], [flare, fingerRadius], [30, fingerRadius]],
    outdir: jobDir,
    plate_env: 1.0,
    receiver_profile: [[-30, fingerRadius], [-flare, fingerRadius], [-neckHalf, Math.min(innerRadius + 0.1, fingerRadius)], [neckHalf, Math.min(innerRadius + 0.1, fingerRadius)], [flare, fingerRadius], [30, fingerRadius]],
    reflect_profile: [[-30, fingerRadius], [30, fingerRadius]],
    ring_shift_mm: ringShift,
    steel_base: look.base,
    steel_rough: look.rough,
    tag: "rf",
  });
  const lookValues = readLook(pose);
  if (lookValues) {
    // Light, material and photo match from the app (pose.ring_fitter.look.derived).
    // One key, one rim that lights the ring only, one fill from the camera side.
    // They replace the four area lights of the template.
    const d = lookValues;
    const areas = [];
    if (d.key.radiance > 0) areas.push({ color: d.key.color, dir: d.key.dir, dist: d.key.dist, radiance: d.key.radiance, size: d.key.size });
    if (d.rim.radiance > 0) areas.push({ color: d.rim.color, diffuse: false, dir: d.rim.dir, dist: d.rim.dist, radiance: d.rim.radiance, size: d.rim.size });
    if (d.fill.radiance > 0) areas.push({ color: d.fill.color, dir: d.fill.dir, dist: d.fill.dist, radiance: d.fill.radiance, size: d.fill.size });
    Object.assign(params, {
      areas,
      glass_rough: d.glass_rough,
      glass_spec: d.glass_spec,
      hdri_mix: d.hdri_mix,
      hdri_rot: d.hdri_rot,
      plate_env: d.plate_env,
      sky_strength: d.sky_strength,
      steel_aniso: d.steel_aniso,
      steel_base: d.steel_base,
      steel_brush: d.steel_brush,
      steel_rough: d.steel_rough,
    });
    const v2 = readReflection(d);
    if (v2) {
      // Version 2: the metal has its own reflection environment. The area lights
      // above keep the diffuse light and the contact shadow. The glass traces no
      // reflections, it gets one analytic soft card.
      const { glass, refl } = v2;
      Object.assign(params, {
        card_strength: refl.plate_card,
        glass_sheen: glass,
        hdri_glossy: refl.hdri,
        plate_env_glossy: refl.plate_env,
        proj_strength: refl.finger_proxy,
        refl_cards: [refl.key_card, refl.rim_card, refl.fill_card].filter((card) => card.radiance > 0),
        refl_gamma: refl.gamma,
        refl_plate_tint: isNumber(refl.plate_tint) ? Math.min(1, Math.max(0, refl.plate_tint)) : 0,
        refl_wash: refl.wash,
        sky_glossy: refl.sky,
        // Look version 3: thin edge ring in the image plane (the bright chamfer line of the bezel).
        ...(isEdgeRing(refl.ring) ? { refl_ring: refl.ring } : {}),
        steel_tangent: d.steel_tangent === "axis" ? "axis" : "around",
      });
    }
  }
  const direction = lookValues ? null : KEY_LIGHTS[keyLight];
  if (direction) {
    // One clear key from the chosen side, the other cards stay as soft fill.
    params.areas = [
      { color: [1, 0.95, 0.9], dir: direction, dist: 350, radiance: 7.0, size: 170 },
      ...params.areas.map((area) => ({ ...area, radiance: area.radiance * 0.4 })),
    ];
  }
  const shortEdge = Math.min(width, height);
  params.comp.grain_patch = [
    Math.round(width * 0.03), Math.round(height * 0.04),
    Math.round(width * 0.03) + Math.round(shortEdge * 0.18), Math.round(height * 0.04) + Math.round(shortEdge * 0.12),
  ];
  params.comp.shadow_reach_px = Math.max(8, Math.round(solve.finger_width_px * 0.22));
  if (lookValues) {
    Object.assign(params.comp, {
      black_level: lookValues.comp.black_level,
      edge_blur: lookValues.comp.edge_blur,
      gain: lookValues.comp.gain,
      grain: lookValues.comp.grain,
      shadow_reach_px: lookValues.comp.shadow_reach_px,
      shadow_strength: lookValues.comp.shadow_strength,
    });
    const shoulder = lookValues.comp.shoulder;
    if (isVector(shoulder, 2) && shoulder[0] > 0 && shoulder[1] > shoulder[0]) params.comp.shoulder = shoulder;
    if (lookValues.comp.shoulder_mode === "max") params.comp.shoulder_mode = "max";
  }
  const screen = readScreen(pose, assetsDir, screenFile);
  if (screen) params.screen = screen;
  return params;
}

export function createRenderBackend({ rendersRoot, pipelineDir, allowOrigin = () => true }) {
  const scriptsDir = path.join(pipelineDir, "scripts");
  const assetsDir = path.join(pipelineDir, "assets");
  const template = JSON.parse(fs.readFileSync(path.join(assetsDir, "params_template.json"), "utf8"));
  const jobs = new Map();
  let active = null;

  function publicJob(job) {
    const files = {};
    for (const [key, file] of Object.entries(job.files)) files[key] = path.join(job.dir, file);
    return {
      ai: job.ai,
      dir: job.dir,
      error: job.error,
      files,
      id: job.id,
      logTail: job.logTail,
      note: job.note,
      photoName: job.photoName,
      progress: job.progress,
      ring: job.ring,
      rings: job.rings,
      seconds: Math.round(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000),
      stage: job.stage,
      status: job.status,
    };
  }

  /**
   * The AI metal pass of one ring in its folder (ring.dir). A failure is soft: a note,
   * the Blender result of the ring stays.
   */
  async function runAiPass(ring, python, finish) {
    const stage = ring.stage;
    if (!aiPassReady()) {
      ring.note = AI_METAL_PASS.enabled
        ? "AI metal pass skipped: set RINGHER_AI_METAL_CLI, RINGHER_AI_METAL_REF and RINGHER_AI_METAL_PROMPT to existing files. The Blender result is kept."
        : "AI metal pass is off (set RINGHER_AI_METAL_PASS=1 to allow it). The Blender result is kept.";
      return;
    }
    stage("AI metal pass: crop", 0.82);
    const prep = await run(python, ["scripts/rf_tools.py", "ai_prep", "final", AI_METAL_PASS.reference], { cwd: ring.dir });
    if (prep.code !== 0) {
      ring.note = `AI metal pass failed at the crop step. The Blender result is kept.\n${tail(prep.output, 6)}`;
      return;
    }
    const words = (FINISHES[finish] ?? FINISHES.mercury).words;
    const prompt = fs.readFileSync(AI_METAL_PASS.prompt, "utf8").replace("{FINISH}", words);
    const aiDir = path.join(ring.dir, "ai");
    fs.writeFileSync(path.join(aiDir, "prompt_v1.txt"), prompt);
    stage("AI metal pass: image edit (about 2 minutes)", 0.86);
    const edit = await run(
      AI_METAL_PASS.cli,
      ["exec", "--skip-git-repo-check", "--ephemeral", "-s", "workspace-write", "-C", aiDir, "-i", "crop1024.png", "-i", "material_ref.png", "-"],
      { cwd: aiDir, input: prompt, timeoutMs: 8 * 60 * 1000 },
    );
    fs.writeFileSync(path.join(aiDir, "ai_edit_log.txt"), edit.output);
    if (!fs.existsSync(path.join(aiDir, "raw_crop.png"))) {
      ring.note = `AI metal pass failed: the image edit did not write raw_crop.png (exit ${edit.code}). The Blender result is kept.\n${tail(edit.output, 6)}`;
      return;
    }
    stage("AI metal pass: shape lock", 0.96);
    const lock = await run(python, ["scripts/lock.py", "ai/raw_crop.png", "v1"], { cwd: ring.dir, env: { OPENCV_IO_ENABLE_OPENEXR: "1" } });
    fs.writeFileSync(path.join(aiDir, "lock_log.txt"), lock.output);
    if (lock.code !== 0 || !fs.existsSync(path.join(aiDir, "v1_locked.png"))) {
      ring.note = `AI metal pass failed at the shape lock. The Blender result is kept.\n${tail(lock.output, 6)}`;
      return;
    }
    fs.copyFileSync(path.join(aiDir, "v1_locked.png"), path.join(ring.dir, "final_ai_locked.png"));
    if (ring.screen) {
      // The image model garbles screen text: the UI goes on again after the lock, on the AI glass.
      stage("AI metal pass: screen UI", 0.98);
      const ui = await run(python, ["scripts/screen_ui.py", "params.json", "final_ai_locked.png", "final_ai_locked.png"], {
        cwd: ring.dir,
        env: { OPENCV_IO_ENABLE_OPENEXR: "1" },
      });
      fs.writeFileSync(path.join(aiDir, "screen_ui_log.txt"), ui.output);
      if (ui.code !== 0) ring.note = `Screen UI failed on the AI result.\n${tail(ui.output, 6)}`;
    }
    fs.copyFileSync(path.join(aiDir, "v1_ring_rgba_locked.png"), path.join(ring.dir, "ring_rgba_ai_locked.png"));
    ring.files.ai = "final_ai_locked.png";
    ring.files.final = "final_ai_locked.png";
    const metrics = /IoU ([0-9.]+)/u.exec(lock.output);
    ring.note = `AI metal pass done${metrics ? `, shape IoU ${metrics[1]}` : ""}.`;
  }

  /**
   * Renders one ring in its folder: plate, pose files, params, the 4 Blender passes,
   * composite, screen UI, final copy, then the AI pass when it is on.
   * plate = { bytes } (the photo of the job) or { file } (the final PNG of the ring before).
   * Returns { files, note } or { error, log }. The folder stays for inspection.
   */
  async function renderRing({ dir, pose, plate: plateSource, python, request, screenFile, stage, photoName }) {
    const ring = { dir, files: {}, note: "", screen: null, stage };
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    for (const file of fs.readdirSync(scriptsDir)) {
      if (file.endsWith(".py")) fs.copyFileSync(path.join(scriptsDir, file), path.join(dir, "scripts", file));
    }
    stage("Preparing the plate");
    let source;
    if (plateSource.file) {
      source = plateSource.file;
    } else {
      const extension = (/\.[a-zA-Z0-9]+$/u.exec(photoName)?.[0] ?? ".jpg").toLowerCase();
      source = path.join(dir, `plate_original${extension}`);
      fs.writeFileSync(source, plateSource.bytes);
    }
    const plate = await run(python, ["scripts/rf_tools.py", "to_png", source, "plate.png"], { cwd: dir });
    const size = /PLATE (\d+) (\d+)/u.exec(plate.output);
    if (plate.code !== 0 || !size) return { error: "The photo could not be read.", log: plate.output };
    const width = Number(size[1]);
    const height = Number(size[2]);
    if (pose.res[0] !== width || pose.res[1] !== height) {
      return { error: `The pose is for ${pose.res[0]} x ${pose.res[1]} px, but the photo is ${width} x ${height} px.`, log: "" };
    }
    fs.writeFileSync(path.join(dir, "pose_hand.json"), JSON.stringify(pose, null, 1));
    // Finger capsule for the shape lock, from the marks.
    const angle = (pose.solve.finger_axis_deg * Math.PI) / 180;
    fs.writeFileSync(path.join(dir, "finger_measure.json"), JSON.stringify({
      dir: [Math.cos(angle), Math.sin(angle)],
      mean: pose.solve.station_px,
      widths: [pose.solve.finger_width_px],
    }, null, 1));
    const params = buildParams({ assetsDir, finish: request.finish, height, jobDir: dir, keyLight: request.keyLight, pose, screenFile, template, width });
    if (CUSTOM_SCREEN.test(String(pose?.ring_fitter?.screen?.id ?? "")) && !params.screen) {
      ring.note = "The screen image did not come with the job. The glass is black.";
    }
    fs.writeFileSync(path.join(dir, "params.json"), JSON.stringify(params, null, 1));

    let log = "";
    for (const [index, pass] of PASSES.entries()) {
      stage(`Blender pass ${index + 1} of ${PASSES.length}: ${pass}`, 0.05 + (index / PASSES.length) * 0.65);
      // Headless only. No --factory-startup: it would break the user's Blender extensions.
      const result = await run(BLENDER_PATH, ["-b", "-P", "scripts/build_render.py", "--", "params.json", pass], {
        cwd: dir,
        timeoutMs: 20 * 60 * 1000,
      });
      log += `\n== ${pass} ==\n${tail(result.output, 40)}`;
      fs.writeFileSync(path.join(dir, "render_log.txt"), log);
      if (!fs.existsSync(path.join(dir, "renders", `rf_${pass}.exr`))) {
        return { error: `The Blender pass "${pass}" failed.`, log: result.output };
      }
    }

    stage("Composite", 0.74);
    const composite = await run(python, ["scripts/composite.py", "params.json", "final"], { cwd: dir, env: { OPENCV_IO_ENABLE_OPENEXR: "1" } });
    log += `\n== composite ==\n${composite.output}`;
    fs.writeFileSync(path.join(dir, "render_log.txt"), log);
    if (composite.code !== 0 || !fs.existsSync(path.join(dir, "final", "composite.png"))) {
      return { error: "The composite step failed.", log: composite.output };
    }
    // Screen UI: light inside the glass through the UV pass. final/composite.png stays the
    // black glass, because the AI metal pass starts from it.
    let blenderImage = path.join(dir, "final", "composite.png");
    ring.screen = params.screen ?? null;
    if (ring.screen) {
      stage("Screen UI", 0.78);
      const ui = await run(python, ["scripts/screen_ui.py", "params.json", "final/composite.png", "final/composite_screen.png"], {
        cwd: dir,
        env: { OPENCV_IO_ENABLE_OPENEXR: "1" },
      });
      log += `\n== screen ui ==\n${ui.output}`;
      fs.writeFileSync(path.join(dir, "render_log.txt"), log);
      if (ui.code !== 0 || !fs.existsSync(path.join(dir, "final", "composite_screen.png"))) {
        return { error: "The screen UI step failed.", log: ui.output };
      }
      blenderImage = path.join(dir, "final", "composite_screen.png");
    }
    const finalName = `${safeName(photoName)}_ringher_final.png`;
    fs.copyFileSync(blenderImage, path.join(dir, finalName));
    for (const file of ["ring_rgba.png", "shadow_multiply.png", "screen_uv.exr", "screen_uv_16bit.png"]) {
      const from = path.join(dir, "final", file);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dir, file));
    }
    ring.files = { blender: finalName, final: finalName, ring: "ring_rgba.png", shadow: "shadow_multiply.png" };

    if (request.ai) await runAiPass(ring, python, request.finish);
    return { files: ring.files, note: ring.note };
  }

  /** Writes the library screen image of the job (it may be gone from the library later). */
  function writeScreenFile(dir, screen) {
    if (!screen?.bytes?.length) return null;
    const extension = SCREEN_EXTENSIONS[screen.mimeType] ?? "png";
    const file = path.join(dir, `screen_custom.${extension}`);
    fs.writeFileSync(file, screen.bytes);
    return file;
  }

  async function runJob(job, request) {
    const fail = (message, log = "") => {
      job.status = "error";
      job.error = message;
      job.logTail = tail(log);
      job.finishedAt = Date.now();
    };
    try {
      if (!fs.existsSync(BLENDER_PATH)) {
        fail(`Blender was not found at ${BLENDER_PATH}. Install Blender or set RINGHER_BLENDER, then render again.`);
        return;
      }
      const python = await findPython(path.join(scriptsDir, "rf_tools.py"));
      if (!python) {
        fail("No python3 with numpy, opencv-python, scipy and Pillow was found. Install them (pip3 install numpy opencv-python scipy pillow) or set RINGHER_PYTHON.");
        return;
      }
      const poses = request.poses;
      const total = poses.length;
      const screenFile = writeScreenFile(job.dir, request.screen);

      if (total === 1) {
        // One ring: the present job, in the job folder itself.
        const result = await renderRing({
          dir: job.dir, photoName: job.photoName, plate: { bytes: request.photo }, pose: poses[0], python, request, screenFile,
          stage: (name, progress) => {
            job.stage = name;
            if (progress !== undefined) job.progress = progress;
          },
        });
        if (result.error) {
          fail(result.error, result.log);
          return;
        }
        job.files = result.files;
        job.note = result.note;
      } else {
        // Many rings: ring k in ring_<k>/, on the final image of ring k-1 (ring 1 on the photo).
        const order = ringOrder(poses);
        const rings = [];
        const notes = [];
        let plate = { bytes: request.photo };
        let last = null;
        for (const [index, requestIndex] of order.entries()) {
          const k = index + 1;
          const pose = poses[requestIndex];
          const dir = path.join(job.dir, ringFolderName(k));
          const label = ringLabel(k, total, pose);
          const startedAt = Date.now();
          job.ring = k;
          const result = await renderRing({
            dir, photoName: job.photoName, plate, pose, python, request, screenFile,
            stage: (name, progress) => {
              job.stage = ringStage(k, total, name);
              if (progress !== undefined) job.progress = ringProgress(k, total, progress);
            },
          });
          const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
          rings.push({ centre: ringCentre(pose), dir: ringFolderName(k), error: result.error ?? null, k, note: result.note ?? "", requestIndex, seconds });
          fs.writeFileSync(path.join(job.dir, "rings.json"), JSON.stringify({ order, rings, total }, null, 1));
          if (result.error) {
            fail(`${label}: ${result.error}`, result.log);
            return;
          }
          if (result.note) notes.push(`${label}: ${result.note}`);
          last = { dir, files: result.files };
          plate = { file: path.join(dir, result.files.final) };
        }
        // The job result keeps its shape: the files of the last ring, copied to the job folder.
        const files = {};
        for (const [key, name] of Object.entries(last.files)) {
          const from = path.join(last.dir, name);
          if (fs.existsSync(from)) {
            fs.copyFileSync(from, path.join(job.dir, name));
            files[key] = name;
          }
        }
        job.files = files;
        job.note = notes.join("\n");
      }

      job.status = "done";
      job.stage = "Done";
      job.progress = 1;
      job.finishedAt = Date.now();
    } catch (error) {
      fail("The render stopped with an unexpected error.", String(error?.stack ?? error));
    } finally {
      if (active === job.id) active = null;
    }
  }

  function send(response, status, body, headers = {}) {
    const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    response.writeHead(status, { "Content-Type": "application/json", ...headers });
    response.end(payload);
  }

  function readBody(request, limit = 120 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      request.on("data", (chunk) => {
        total += chunk.length;
        if (total > limit) {
          reject(new Error("The request is too large."));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      request.on("end", () => resolve(Buffer.concat(chunks)));
      request.on("error", reject);
    });
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const cors = {};
    if (origin) {
      if (!allowOrigin(origin)) {
        send(response, 403, { error: "Origin not allowed." });
        return;
      }
      cors["Access-Control-Allow-Origin"] = origin;
      cors["Access-Control-Allow-Headers"] = "Content-Type";
      cors["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
      cors.Vary = "Origin";
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, cors);
      response.end();
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const parts = url.pathname.split("/").filter(Boolean);
    try {
      if (request.method === "GET" && url.pathname === "/api/health") {
        send(response, 200, { aiMetalPass: aiPassReady(), blender: fs.existsSync(BLENDER_PATH), busy: active !== null, ok: true, rendersRoot }, cors);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/jobs") {
        if (active) {
          send(response, 409, { error: "A final render is running. Wait until it ends." }, cors);
          return;
        }
        const body = JSON.parse((await readBody(request)).toString("utf8"));
        // `poses` (1 to 6 rings) or the present single `pose`.
        const rings = readJobPoses(body);
        if (rings.error || !body.photoBase64) {
          send(response, 400, { error: rings.error ?? "The photo and the pose are required." }, cors);
          return;
        }
        const photoName = path.basename(String(body.photoName ?? "photo.jpg"));
        const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const dir = path.join(rendersRoot, safeName(photoName), timestamp());
        fs.mkdirSync(dir, { recursive: true });
        const job = { ai: body.ai === true, dir, error: null, files: {}, finishedAt: null, id, logTail: "", note: "", photoName, progress: 0.02, ring: 1, rings: rings.poses.length, stage: "Starting", startedAt: Date.now(), status: "running" };
        jobs.set(id, job);
        active = id;
        void runJob(job, { ai: job.ai, finish: body.finish, keyLight: body.keyLight ?? "auto", photo: Buffer.from(body.photoBase64, "base64"), poses: rings.poses,
          screen: typeof body.screenBase64 === "string" && body.screenBase64
            ? { bytes: Buffer.from(body.screenBase64, "base64"), mimeType: String(body.screenMimeType ?? "image/png") }
            : null });
        send(response, 200, publicJob(job), cors);
        return;
      }
      // Files and folders inside the renders folder only.
      const requested = url.searchParams.get("p");
      const inside = (target) => {
        const resolved = path.resolve(target);
        return resolved === path.resolve(rendersRoot) || resolved.startsWith(path.resolve(rendersRoot) + path.sep);
      };
      if (request.method === "GET" && url.pathname === "/api/file" && requested) {
        const file = path.resolve(requested);
        if (!inside(file) || !file.endsWith(".png") || !fs.existsSync(file)) {
          send(response, 404, { error: "File not found." }, cors);
          return;
        }
        const headers = { ...cors, "Cache-Control": "no-store", "Content-Type": "image/png" };
        if (url.searchParams.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${path.basename(file)}"`;
        response.writeHead(200, headers);
        fs.createReadStream(file).pipe(response);
        return;
      }
      if (request.method === "POST" && url.pathname === "/api/open" && requested) {
        if (!inside(requested) || !fs.existsSync(requested)) {
          send(response, 404, { error: "Folder not found." }, cors);
          return;
        }
        await run("/usr/bin/open", [path.resolve(requested)]);
        send(response, 200, { ok: true }, cors);
        return;
      }
      if (parts[0] === "api" && parts[1] === "jobs" && parts[2]) {
        const job = jobs.get(parts[2]);
        if (!job) {
          send(response, 404, { error: "This render is not known. The backend started again after it." }, cors);
          return;
        }
        if (request.method === "GET" && parts.length === 3) {
          send(response, 200, publicJob(job), cors);
          return;
        }
        if (request.method === "POST" && parts[3] === "open") {
          await run("/usr/bin/open", [job.dir]);
          send(response, 200, { ok: true }, cors);
          return;
        }
        if (request.method === "GET" && parts[3] === "file" && parts[4]) {
          const name = path.basename(decodeURIComponent(parts[4]));
          const file = path.join(job.dir, name);
          if (!Object.values(job.files).includes(name) || !fs.existsSync(file)) {
            send(response, 404, { error: "File not found." }, cors);
            return;
          }
          const headers = { ...cors, "Cache-Control": "no-store", "Content-Type": "image/png" };
          if (url.searchParams.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${name}"`;
          response.writeHead(200, headers);
          fs.createReadStream(file).pipe(response);
          return;
        }
      }
      send(response, 404, { error: "Not found." }, cors);
    } catch (error) {
      send(response, 500, { error: String(error?.message ?? error) }, cors);
    }
  });

  return {
    getJob: (id) => (jobs.has(id) ? publicJob(jobs.get(id)) : null),
    listen: (port = 0) =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve(server.address().port));
      }),
    server,
  };
}

/** Local page origins only: the dev server, a preview, or the packaged app. */
export function isLocalOrigin(origin) {
  return /^(https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?|file:\/\/.*|app:\/\/.*|null)$/u.test(origin);
}
