/** Decoded photos of this session, keyed by the runtime resource reference. */
const photos = new Map<string, HTMLImageElement | ImageBitmap>();

export function rememberPhoto(resourceRef: string, image: HTMLImageElement | ImageBitmap): void {
  photos.set(resourceRef, image);
  if (photos.size > 4) {
    const oldest = photos.keys().next().value;
    if (oldest !== undefined && oldest !== resourceRef) photos.delete(oldest);
  }
}

export function recallPhoto(resourceRef: string): HTMLImageElement | ImageBitmap | null {
  return photos.get(resourceRef) ?? null;
}
