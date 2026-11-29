/**
 * Key guard for the before / after compare and the look clipboard shortcuts.
 * - Hold the backslash key: the ring layer hides. Release: it comes back.
 * - Cmd+Shift+C (Ctrl+Shift+C): copy look. Cmd+Shift+V (Ctrl+Shift+V): paste look.
 * Nothing happens while a text field has focus. Compare does not start while a drag is active.
 */

export type KeyLike = Readonly<{
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
}>;

/** The parts of a DOM element the guard reads. */
export type TargetLike = Readonly<{
  tagName?: string;
  isContentEditable?: boolean;
  type?: string;
  getAttribute?: (name: string) => string | null;
}>;

/** Input types that do not take text: keys on them still work. */
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);

/** True when the key goes into a text field (input, textarea, select, contenteditable, textbox). */
export function isTextEntryTarget(target: TargetLike | null | undefined): boolean {
  if (!target) return false;
  const tag = (target.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((target.type ?? "text").toLowerCase());
  if (target.isContentEditable) return true;
  return target.getAttribute?.("role") === "textbox";
}

export function isCompareKey(event: KeyLike): boolean {
  return event.code === "Backslash" || event.key === "\\";
}

export type CompareGuard = Readonly<{
  /** The element with focus (document.activeElement) or the event target. */
  target: TargetLike | null | undefined;
  /** True while a pointer button is down on the page (a drag can be active). */
  pointerDown: boolean;
}>;

/** True when a key press starts the compare. */
export function shouldStartCompare(event: KeyLike, guard: CompareGuard): boolean {
  if (!isCompareKey(event)) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (isTextEntryTarget(guard.target)) return false;
  return !guard.pointerDown;
}

/** True when a key release ends the compare. Shift can change the key to "|", so the code is checked too. */
export function shouldEndCompare(event: KeyLike): boolean {
  return isCompareKey(event) || event.key === "|";
}

export type LookShortcut = "copy" | "paste";

/** Cmd+Shift+C or Cmd+Shift+V (Ctrl on other systems), never with Option. */
export function lookShortcut(event: KeyLike, target: TargetLike | null | undefined): LookShortcut | null {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return null;
  if (event.repeat) return null;
  if (isTextEntryTarget(target)) return null;
  const key = event.key.toLowerCase();
  if (event.code === "KeyC" || key === "c") return "copy";
  if (event.code === "KeyV" || key === "v") return "paste";
  return null;
}

/** Cmd+D (Ctrl+D on other systems), no Shift, no Option, not a held key, not in a text field. */
export function isDuplicateShortcut(event: KeyLike, target: TargetLike | null | undefined): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false;
  if (event.code !== "KeyD" && event.key.toLowerCase() !== "d") return false;
  if (event.repeat) return false;
  return !isTextEntryTarget(target);
}

/** The editor window title is "<project name> - RingHer" (project-sync.tsx). */
export const WINDOW_TITLE_SUFFIX = " - RingHer";

/** The editor window title for a project. */
export function projectWindowTitle(projectName: string): string {
  return `${projectName}${WINDOW_TITLE_SUFFIX}`;
}

/** The name a copied look says it came from: the project name in the title, else the photo name. */
export function lookSourceFromTitle(title: string, photoName: string): string {
  return title.endsWith(WINDOW_TITLE_SUFFIX) && title.length > WINDOW_TITLE_SUFFIX.length
    ? title.slice(0, -WINDOW_TITLE_SUFFIX.length)
    : photoName;
}
