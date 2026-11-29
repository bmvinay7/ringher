// RingHer screens library: UI images for the ring screen.
// Folder <rendersRoot>/Screens/: image files <screenId>.<ext> and screens.json.
// Small thumbnails are kept in Screens/.thumbs/ and made again when one is missing.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ID_PATTERN = /^[a-z0-9-]{6,64}$/u;
/** File types that the library accepts. HEIC and HEIF become JPEG. */
export const SCREEN_FILE_TYPES = ["png", "jpg", "jpeg", "webp", "heic", "heif"];
const MIME_OF_EXTENSION = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };
const THUMB_EDGE_PX = 320;
const NAME_MAX = 120;
const SIPS = "/usr/bin/sips";

function safeId(id) {
  const value = String(id ?? "");
  if (!ID_PATTERN.test(value)) throw new Error("This screen id is not valid.");
  return value;
}

function newId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}`;
}

function run(command, args) {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout));
    });
  });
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

/** Image type from the first bytes (the file extension can be wrong). */
function sniffExtension(bytes) {
  const b = Buffer.from(bytes);
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return "png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return "jpg";
  if (b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

async function convertToJpeg(file) {
  const out = path.join(os.tmpdir(), `ring-fitter-screen-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.jpg`);
  try {
    await run(SIPS, ["-s", "format", "jpeg", "-s", "formatOptions", "95", file, "--out", out]);
    return await fs.promises.readFile(out);
  } finally {
    await fs.promises.rm(out, { force: true });
  }
}

/** Pixel size with sips, for files whose header this module does not read. */
async function sipsSize(file) {
  try {
    const text = await run(SIPS, ["-g", "pixelWidth", "-g", "pixelHeight", file]);
    const width = Number(/pixelWidth:\s*(\d+)/u.exec(text)?.[1]);
    const height = Number(/pixelHeight:\s*(\d+)/u.exec(text)?.[1]);
    return width > 0 && height > 0 ? { height, width } : null;
  } catch {
    return null;
  }
}

/**
 * The store. `trash(path)` moves a file to the Trash (Electron shell.trashItem in the app).
 * Without `trash` the file is deleted (tests only).
 */
export function createScreenStore({ rendersRoot, trash }) {
  const root = path.join(rendersRoot, "Screens");
  const thumbs = path.join(root, ".thumbs");
  const indexFile = path.join(root, "screens.json");
  let queue = Promise.resolve();

  /** All writes go through one queue, so two quick changes do not lose one another. */
  function serial(task) {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  }

  async function readIndex() {
    try {
      const value = JSON.parse(await fs.promises.readFile(indexFile, "utf8"));
      return Array.isArray(value)
        ? value.filter((item) => item && ID_PATTERN.test(String(item.id)) && typeof item.file === "string")
        : [];
    } catch {
      return [];
    }
  }

  async function writeIndex(items) {
    await fs.promises.mkdir(root, { recursive: true });
    const temp = `${indexFile}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify(items, null, 1));
    await fs.promises.rename(temp, indexFile);
  }

  /** The image file of a record, only when it is a plain file name in the folder. */
  function fileOf(item) {
    const name = path.basename(String(item.file));
    if (name !== item.file || !name.startsWith(`${item.id}.`)) return null;
    return path.join(root, name);
  }

  const thumbOf = (id) => path.join(thumbs, `${safeId(id)}.png`);

  async function makeThumb(id, source) {
    await fs.promises.mkdir(thumbs, { recursive: true });
    const out = thumbOf(id);
    const size = (await sipsSize(source)) ?? { height: THUMB_EDGE_PX, width: THUMB_EDGE_PX };
    // Small images keep their size: sips -Z also makes images bigger.
    const edge = Math.min(THUMB_EDGE_PX, Math.max(size.width, size.height));
    await run(SIPS, ["-Z", String(edge), "-s", "format", "png", source, "--out", out]);
    return out;
  }

  async function thumbUrl(item) {
    const source = fileOf(item);
    if (!source) return null;
    let file = thumbOf(item.id);
    try {
      if (!fs.existsSync(file)) file = await makeThumb(item.id, source);
      const bytes = await fs.promises.readFile(file);
      return `data:image/png;base64,${bytes.toString("base64")}`;
    } catch {
      return null;
    }
  }

  /** Reads one file as { bytes, extension }. HEIC and HEIF become JPEG. */
  async function readImageFile(file) {
    const extension = path.extname(file).slice(1).toLowerCase();
    if (!SCREEN_FILE_TYPES.includes(extension)) throw new Error("This file type is not an image that RingHer can use.");
    const bytes = extension === "heic" || extension === "heif" ? await convertToJpeg(file) : await fs.promises.readFile(file);
    const sniffed = sniffExtension(bytes);
    if (!sniffed) throw new Error("The file is not a PNG, JPEG, WebP or HEIC image.");
    return { bytes, extension: sniffed };
  }

  async function addOne(items, file, addedAt) {
    const { bytes, extension } = await readImageFile(file);
    const hash = crypto.createHash("sha256").update(bytes).digest("hex");
    // The same image again: give back the screen that the library has.
    const same = items.find((item) => item.hash === hash && fileOf(item) && fs.existsSync(fileOf(item)));
    if (same) return same.id;
    const id = newId();
    const name = `${id}.${extension}`;
    const target = path.join(root, name);
    await fs.promises.writeFile(target, bytes);
    const size = imageSize(bytes) ?? (await sipsSize(target)) ?? { height: 0, width: 0 };
    try {
      await makeThumb(id, target);
    } catch {
      // list() tries again.
    }
    const base = path.basename(file, path.extname(file)).trim().slice(0, NAME_MAX) || "Screen";
    items.push({ addedAt, file: name, hash, height: size.height, id, name: base, width: size.width });
    return id;
  }

  return {
    root,

    /** [{ id, name, width, height, thumb }] newest first. */
    async list() {
      const items = await readIndex();
      const present = items.filter((item) => {
        const file = fileOf(item);
        return file && fs.existsSync(file);
      });
      present.sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
      return Promise.all(
        present.map(async (item) => ({
          height: item.height,
          id: item.id,
          name: item.name,
          thumb: await thumbUrl(item),
          width: item.width,
        })),
      );
    },

    /**
     * Adds image files. Resolves to { ids, failed: [{ file, reason }] }.
     * The ids keep the order of the files. A file already in the library gives its id.
     */
    async add(files) {
      return serial(async () => {
        await fs.promises.mkdir(root, { recursive: true });
        const items = await readIndex();
        const ids = [];
        const failed = [];
        const start = Date.now();
        for (const [index, file] of files.map(String).entries()) {
          try {
            // Later files are a little newer, so the last file of a batch is first in the list.
            ids.push(await addOne(items, file, new Date(start + index).toISOString()));
          } catch (error) {
            failed.push({ file, reason: String(error?.message ?? error) });
          }
        }
        await writeIndex(items);
        return { failed, ids: [...new Set(ids)] };
      });
    },

    async rename(id, name) {
      const key = safeId(id);
      const clean = String(name ?? "").replace(/\s+/gu, " ").trim().slice(0, NAME_MAX);
      if (!clean) throw new Error("The screen name is empty.");
      return serial(async () => {
        const items = await readIndex();
        const item = items.find((entry) => entry.id === key);
        if (!item) throw new Error("This screen is not in the library.");
        item.name = clean;
        await writeIndex(items);
      });
    },

    /** Moves the image to the Trash and takes it out of screens.json. */
    async remove(id) {
      const key = safeId(id);
      return serial(async () => {
        const items = await readIndex();
        const item = items.find((entry) => entry.id === key);
        if (!item) throw new Error("This screen is not in the library.");
        const file = fileOf(item);
        if (file && fs.existsSync(file)) {
          if (trash) await trash(file);
          else await fs.promises.rm(file, { force: true });
        }
        await fs.promises.rm(thumbOf(key), { force: true });
        await writeIndex(items.filter((entry) => entry.id !== key));
      });
    },

    /** { bytes, mimeType, width, height } or null when the library does not have the screen. */
    async getImage(id) {
      const key = safeId(id);
      const item = (await readIndex()).find((entry) => entry.id === key);
      const file = item ? fileOf(item) : null;
      if (!item || !file) return null;
      try {
        const bytes = await fs.promises.readFile(file);
        const extension = path.extname(file).slice(1).toLowerCase();
        return {
          bytes: new Uint8Array(bytes),
          height: item.height,
          mimeType: MIME_OF_EXTENSION[extension] ?? "image/jpeg",
          width: item.width,
        };
      } catch {
        return null;
      }
    },

    /** Absolute path of the image file, or null (for the project copy). */
    async filePath(id) {
      const key = safeId(id);
      const item = (await readIndex()).find((entry) => entry.id === key);
      const file = item ? fileOf(item) : null;
      return file && fs.existsSync(file) ? file : null;
    },
  };
}
