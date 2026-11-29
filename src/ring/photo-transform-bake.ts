import * as React from "react";

import type { ToolcraftImageAsset } from "@/toolcraft/runtime";
import { useToolcraftDispatch } from "@/toolcraft/runtime/react";
import { toast } from "@/toolcraft/ui";

import { openPhoto } from "./host-commands";
import { recallPhoto } from "./photo-cache";
import { bakePhoto, isIdentity, mapMarks, nextPhotoName } from "./photo-transform";
import { hasStoredRings, mapAllRingMarks, readRings } from "./ring-list";
import { readMarksStore, readStoredMarks, type StoredMarks } from "./ring-state";
import { RING_TARGETS } from "./ring-targets";

/**
 * Watches the photo transform. When the user turns or flips the photo, it
 * makes a new photo file with the pixels turned, moves the marks to it and
 * loads it in place of the old photo.
 */
export function usePhotoTransformBake(
  photo: ToolcraftImageAsset | null,
  values: Readonly<Record<string, unknown>>,
): void {
  const dispatch = useToolcraftDispatch();
  const busy = React.useRef(false);
  const tRef = React.useRef<NonNullable<ToolcraftImageAsset["transform"]>>({});
  const latestValues = React.useRef(values);
  latestValues.current = values;
  const transform = photo?.transform;

  React.useEffect(() => {
    if (!photo || isIdentity(transform) || busy.current) return;
    const image = recallPhoto(photo.resourceRef);
    if (!image) return; // the photo is not decoded yet; the effect runs again later
    busy.current = true;
    void (async () => {
      const width = image.width;
      const height = image.height;
      const t = transform ?? {};
      tRef.current = t;
      const png = /\.png$/iu.test(photo.fileName);
      const canvas = bakePhoto(image, width, height, t);
      const blob = await canvas.convertToBlob(png ? { type: "image/png" } : { quality: 0.95, type: "image/jpeg" });
      const name = nextPhotoName(photo.fileName, png ? "png" : "jpg");

      // Marks of the old photo (every ring), moved to the new photo name in one step.
      const current = latestValues.current;
      const move = (marks: StoredMarks) => mapMarks(marks, width, height, t);
      const store = readMarksStore(current);
      const patch: Record<string, unknown> = {
        [RING_TARGETS.marks]: { ...store, [name]: move(readStoredMarks(current, photo.fileName)) },
      };
      // A one-ring project keeps no ring list, so old projects stay unchanged.
      if (hasStoredRings(current, photo.fileName)) {
        patch[RING_TARGETS.rings] = mapAllRingMarks(readRings(current, photo.fileName), name, move);
      }
      dispatch({ label: "Turn photo", type: "controls.apply", values: patch });
      // The new photo takes the place of the old one.
      dispatch({ mediaId: photo.id, type: "media.delete" });
      await openPhoto({
        bytes: new Uint8Array(await blob.arrayBuffer()),
        mimeType: blob.type,
        name,
        type: "open-photo",
      });
    })()
      .catch((error: unknown) => {
        toast.error(`The photo did not turn: ${error instanceof Error ? error.message : String(error)}`);
        // Undo the screen-only transform, so the marks stay on the finger.
        const t = tRef.current;
        const undo = t.flipHorizontal ? "flip-horizontal" : t.flipVertical ? "flip-vertical" : "rotate-left";
        dispatch({ mediaId: photo.id, operation: undo, type: "media.transform" });
      })
      .finally(() => {
        busy.current = false;
      });
  }, [dispatch, photo, transform]);
}
