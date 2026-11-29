/**
 * Image bytes of the screen on the ring: library first (Mac app bridge
 * `getScreenImage`), project copy second (the copies that the project folder
 * keeps in `screens/`, given to the editor when the project loads).
 */
import { getBridge, type ScreenImage } from "./host";

const projectCopies = new Map<string, ScreenImage>();
const cache = new Map<string, Promise<ScreenImage | null>>();

/** Project load: the copies of the library screens that this project used. */
export function setProjectScreenCopies(copies: readonly (ScreenImage & Readonly<{ id: string }>)[]): void {
  projectCopies.clear();
  for (const copy of copies) {
    projectCopies.set(copy.id, { bytes: copy.bytes, height: copy.height, mimeType: copy.mimeType, width: copy.width });
  }
  cache.clear();
}

/** Forget cached bytes (the library changed). */
export function clearScreenImageCache(): void {
  cache.clear();
}

export function loadScreenImage(id: string): Promise<ScreenImage | null> {
  let pending = cache.get(id);
  if (!pending) {
    pending = (async () => {
      try {
        const image = await getBridge()?.getScreenImage?.(id);
        if (image?.bytes) return { ...image, bytes: new Uint8Array(image.bytes) };
      } catch {
        // The library is not available. Try the project copy.
      }
      return projectCopies.get(id) ?? null;
    })();
    cache.set(id, pending);
    void pending.then((image) => {
      if (!image) cache.delete(id); // try again later, the library can get it
    });
  }
  return pending;
}
