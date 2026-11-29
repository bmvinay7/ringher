// RingHer projects: one folder for each project.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ID_PATTERN = /^[a-z0-9-]{6,64}$/u;
const SCREEN_ID = /^[a-z0-9-]{6,64}$/u;
const SCREEN_MIME = { jpeg: "image/jpeg", jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const PHOTO_EXTENSIONS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

function safeId(id) {
  const value = String(id ?? "");
  if (!ID_PATTERN.test(value)) throw new Error("This project id is not valid.");
  return value;
}

function newId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

/** Reads the pixel size from PNG, JPEG or WebP bytes. Returns null when it is not known. */
function imageSize(bytes) {
  const b = Buffer.from(bytes);
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { height: b.readUInt32BE(20), width: b.readUInt32BE(16) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = b[i + 1];
      const length = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += 2 + length;
    }
  }
  if (b.length > 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    const kind = b.toString("ascii", 12, 16);
    if (kind === "VP8X") return { height: 1 + b.readUIntLE(27, 3), width: 1 + b.readUIntLE(24, 3) };
    if (kind === "VP8 ") return { height: b.readUInt16LE(28) & 0x3fff, width: b.readUInt16LE(26) & 0x3fff };
    if (kind === "VP8L") {
      const bits = b.readUInt32LE(21);
      return { height: ((bits >> 14) & 0x3fff) + 1, width: (bits & 0x3fff) + 1 };
    }
  }
  return null;
}

export function createProjectStore({ rendersRoot }) {
  const root = path.join(rendersRoot, "Projects");
  // The Screens library: <rendersRoot>/Screens/<screenId>.<ext>.
  const screensRoot = path.join(rendersRoot, "Screens");

  /** The image file of a screen id in a folder (`<id>.<ext>`), or null. */
  async function screenFileIn(dir, screenId) {
    try {
      const name = (await fs.promises.readdir(dir)).find(
        (file) => path.basename(file, path.extname(file)) === screenId && SCREEN_MIME[path.extname(file).slice(1).toLowerCase()],
      );
      return name ? path.join(dir, name) : null;
    } catch {
      return null;
    }
  }

  /**
   * A project that uses a library screen ("custom:<id>") keeps a copy in `screens/<id>.<ext>`,
   * so it still renders when the screen is later removed from the library.
   */
  async function copyActiveScreen(id, values) {
    const value = String(values?.["screen.ui"] ?? "");
    if (!value.startsWith("custom:")) return;
    const screenId = value.slice("custom:".length);
    if (!SCREEN_ID.test(screenId)) return;
    const projectScreens = path.join(dirOf(id), "screens");
    if (await screenFileIn(projectScreens, screenId)) return;
    const source = await screenFileIn(screensRoot, screenId);
    if (!source) return;
    await fs.promises.mkdir(projectScreens, { recursive: true });
    await fs.promises.copyFile(source, path.join(projectScreens, path.basename(source)));
  }

  /** The project copies of library screens, for the editor (library first, these second). */
  async function readProjectScreens(id) {
    const dir = path.join(dirOf(id), "screens");
    let names = [];
    try {
      names = await fs.promises.readdir(dir);
    } catch {
      return [];
    }
    const screens = [];
    for (const name of names) {
      const extension = path.extname(name).slice(1).toLowerCase();
      const screenId = path.basename(name, path.extname(name));
      if (!SCREEN_MIME[extension] || !SCREEN_ID.test(screenId)) continue;
      const bytes = await fs.promises.readFile(path.join(dir, name));
      const size = imageSize(bytes) ?? { height: 0, width: 0 };
      screens.push({ bytes: new Uint8Array(bytes), height: size.height, id: screenId, mimeType: SCREEN_MIME[extension], width: size.width });
    }
    return screens;
  }
  const dirOf = (id) => path.join(root, safeId(id));
  const jsonOf = (id) => path.join(dirOf(id), "project.json");

  async function read(id) {
    return JSON.parse(await fs.promises.readFile(jsonOf(id), "utf8"));
  }

  async function write(project) {
    const file = jsonOf(project.id);
    const temp = `${file}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify(project, null, 1));
    await fs.promises.rename(temp, file);
  }

  /** Number of finished final renders for the project photo (render folders keep the photo name). */
  function renderCount(project) {
    const base = String(project.photoName ?? "").replace(/\.[^.]+$/u, "").replace(/[^a-zA-Z0-9._-]+/gu, "-").slice(0, 80) || "photo";
    const folder = path.join(rendersRoot, base);
    try {
      return fs.readdirSync(folder).filter((name) => {
        try {
          return fs.readdirSync(path.join(folder, name)).some((file) => file.endsWith("_ringher_final.png"));
        } catch {
          return false;
        }
      }).length;
    } catch {
      return 0;
    }
  }

  async function summary(project) {
    let thumb = null;
    try {
      const bytes = await fs.promises.readFile(path.join(dirOf(project.id), "thumb.jpg"));
      thumb = `data:image/jpeg;base64,${bytes.toString("base64")}`;
    } catch {
      thumb = null;
    }
    return {
      createdAt: project.createdAt,
      height: project.height ?? null,
      id: project.id,
      name: project.name,
      photoName: project.photoName,
      renderCount: renderCount(project),
      thumb,
      updatedAt: project.updatedAt,
      width: project.width ?? null,
    };
  }

  async function writePhoto(id, bytes, mimeType) {
    const extension = PHOTO_EXTENSIONS[mimeType] ?? "jpg";
    const dir = dirOf(id);
    for (const name of await fs.promises.readdir(dir)) {
      if (name.startsWith("photo.")) await fs.promises.rm(path.join(dir, name), { force: true });
    }
    const photoFile = `photo.${extension}`;
    await fs.promises.writeFile(path.join(dir, photoFile), Buffer.from(bytes));
    return { photoFile, ...(imageSize(bytes) ?? {}) };
  }

  return {
    root,

    async list() {
      await fs.promises.mkdir(root, { recursive: true });
      const projects = [];
      for (const name of await fs.promises.readdir(root)) {
        if (!ID_PATTERN.test(name)) continue;
        try {
          projects.push(await read(name));
        } catch {
          // A folder without a valid project.json is not a project.
        }
      }
      projects.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return Promise.all(projects.map(summary));
    },

    /** photo = { bytes, name, mimeType }. */
    async create(photo) {
      const id = newId();
      await fs.promises.mkdir(dirOf(id), { recursive: true });
      const now = new Date().toISOString();
      const written = await writePhoto(id, photo.bytes, photo.mimeType);
      const project = {
        createdAt: now,
        id,
        name: path.basename(photo.name, path.extname(photo.name)),
        photoName: photo.name,
        updatedAt: now,
        values: {},
        version: 1,
        ...written,
      };
      await write(project);
      return id;
    },

    async load(id) {
      const project = await read(id);
      const bytes = await fs.promises.readFile(path.join(dirOf(id), project.photoFile));
      const extension = path.extname(project.photoFile).slice(1);
      const mimeType = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : "image/jpeg";
      // Old projects have no screens/ folder: the list is empty.
      const screens = await readProjectScreens(id);
      return { photo: { bytes: new Uint8Array(bytes), mimeType, name: project.photoName }, project, screens };
    },

    async save(id, patch) {
      const project = await read(id);
      if (patch.values && typeof patch.values === "object") {
        const values = { ...patch.values };
        delete values["source.photo"];
        project.values = values;
        await copyActiveScreen(id, values);
      }
      if (patch.photo?.bytes) {
        Object.assign(project, await writePhoto(id, patch.photo.bytes, patch.photo.mimeType));
        project.photoName = String(patch.photo.name);
      }
      if (patch.thumb) await fs.promises.writeFile(path.join(dirOf(id), "thumb.jpg"), Buffer.from(patch.thumb));
      project.updatedAt = new Date().toISOString();
      await write(project);
      return summary(project);
    },

    async rename(id, name) {
      const clean = String(name ?? "").trim().slice(0, 120);
      if (!clean) throw new Error("The project name is empty.");
      const project = await read(id);
      project.name = clean;
      project.updatedAt = new Date().toISOString();
      await write(project);
    },

    async duplicate(id) {
      const source = await read(id);
      const copyId = newId();
      await fs.promises.cp(dirOf(id), dirOf(copyId), { recursive: true });
      const now = new Date().toISOString();
      await write({ ...source, createdAt: now, id: copyId, name: `${source.name} copy`, updatedAt: now });
      return copyId;
    },

    dir: dirOf,
  };
}
