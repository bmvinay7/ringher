/**
 * Copy look and paste look between projects.
 * The look is every value whose target starts with look., light., material. or match.
 * It does not hold fit, finger marks, source, screen or final values.
 */
import { RING_FINISHES, RING_TARGETS } from "./ring-targets";

export const LOOK_CLIPBOARD_KEY = "ring-fitter:look-clipboard";
export const LOOK_CLIPBOARD_VERSION = 1;

const LOOK_PREFIXES = ["look.", "light.", "material.", "match."] as const;

export const LOOK_TARGETS: readonly string[] = Object.freeze(
  Object.values(RING_TARGETS).filter((target) => LOOK_PREFIXES.some((prefix) => target.startsWith(prefix))),
);

const LOOK_TARGET_SET: ReadonlySet<string> = new Set(LOOK_TARGETS);

export function isLookTarget(target: string): boolean {
  return LOOK_TARGET_SET.has(target);
}

export type LookValue = number | string | boolean;

export type LookClipboard = Readonly<{
  version: typeof LOOK_CLIPBOARD_VERSION;
  copiedAt: string;
  from: string;
  values: Readonly<Record<string, LookValue>>;
}>;

type Values = Readonly<Record<string, unknown>>;

function isLookValue(value: unknown): value is LookValue {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" || typeof value === "boolean";
}

/** The look values of a project, ready to store. Values that are not set are left out. */
export function buildLookClipboard(values: Values, from: string, now: Date = new Date()): LookClipboard {
  const look: Record<string, LookValue> = {};
  for (const target of LOOK_TARGETS) {
    const value = values[target];
    if (isLookValue(value)) look[target] = value;
  }
  return { copiedAt: now.toISOString(), from, values: look, version: LOOK_CLIPBOARD_VERSION };
}

/** Reads stored text. Returns null for empty, broken or unknown data. */
export function parseLookClipboard(raw: string | null | undefined): LookClipboard | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  if (record.version !== LOOK_CLIPBOARD_VERSION) return null;
  const values = record.values;
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  const clean: Record<string, LookValue> = {};
  for (const [target, value] of Object.entries(values as Record<string, unknown>)) {
    if (isLookTarget(target) && isLookValue(value)) clean[target] = value;
  }
  if (Object.keys(clean).length === 0) return null;
  return {
    copiedAt: typeof record.copiedAt === "string" ? record.copiedAt : "",
    from: typeof record.from === "string" ? record.from : "",
    values: clean,
    version: LOOK_CLIPBOARD_VERSION,
  };
}

function sameKind(candidate: LookValue, current: unknown): boolean {
  if (typeof current === "number") return typeof candidate === "number" && Number.isFinite(candidate);
  return typeof candidate === typeof current;
}

export type LookPatch = Readonly<{
  /** Values to write. Only known look targets with the type of the current value. */
  values: Readonly<Record<string, LookValue>>;
  /** Targets in the clipboard that were not used. */
  skipped: readonly string[];
}>;

/** The values of a clipboard that can go onto the current project. */
export function lookPatch(clipboard: LookClipboard, current: Values): LookPatch {
  const values: Record<string, LookValue> = {};
  const skipped: string[] = [];
  for (const [target, candidate] of Object.entries(clipboard.values)) {
    const ok =
      isLookTarget(target) &&
      sameKind(candidate, current[target]) &&
      (target !== RING_TARGETS.finish || (RING_FINISHES as readonly string[]).includes(candidate as string));
    if (ok) values[target] = candidate;
    else skipped.push(target);
  }
  return { skipped, values };
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readLookClipboard(storage: StorageLike | null = defaultStorage()): LookClipboard | null {
  if (!storage) return null;
  try {
    return parseLookClipboard(storage.getItem(LOOK_CLIPBOARD_KEY));
  } catch {
    return null;
  }
}

/** Stores the clipboard. Returns false when the storage is blocked or full. */
export function writeLookClipboard(clipboard: LookClipboard, storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(LOOK_CLIPBOARD_KEY, JSON.stringify(clipboard));
    return true;
  } catch {
    return false;
  }
}
