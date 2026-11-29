import * as React from "react";

import { detectHands, type DetectedHand } from "./hand-detect";
import { recallPhoto } from "./photo-cache";

/** Wait after the photo is ready, so the first ring draw comes before the detection (it blocks the main thread). */
const DETECT_DELAY_MS = 600;

/** Results of this session, by photo resource. Memory only: never in runtime values. */
const detected = new Map<string, readonly DetectedHand[]>();
const running = new Map<string, Promise<readonly DetectedHand[]>>();

function runDetection(resourceRef: string, width: number, height: number): Promise<readonly DetectedHand[]> {
  const known = detected.get(resourceRef);
  if (known) return Promise.resolve(known);
  const pending = running.get(resourceRef);
  if (pending) return pending;
  const image = recallPhoto(resourceRef);
  if (!image) return Promise.resolve([]);
  const job = detectHands(image, width, height)
    .then((hands) => {
      detected.set(resourceRef, hands);
      if (detected.size > 4) {
        const oldest = detected.keys().next().value;
        if (oldest !== undefined && oldest !== resourceRef) detected.delete(oldest);
      }
      return hands as readonly DetectedHand[];
    })
    .catch((error: unknown) => {
      // Quiet: no hand dots for this photo. The user can still place the marks.
      console.warn("Hand detection failed", error);
      detected.set(resourceRef, []);
      return [] as readonly DetectedHand[];
    })
    .finally(() => running.delete(resourceRef));
  running.set(resourceRef, job);
  return job;
}

/**
 * Hands in the photo, detected once for each photo resource. `readyKey` is the
 * resource whose image the renderer has (ring-canvas usePhotoImage). Empty until
 * the detection is done, and for a photo with no hands.
 */
export function useDetectedHands(
  readyKey: string | null,
  width: number,
  height: number,
): readonly DetectedHand[] {
  const [result, setResult] = React.useState<Readonly<{ key: string; hands: readonly DetectedHand[] }> | null>(null);

  React.useEffect(() => {
    if (!readyKey || width <= 0 || height <= 0) return;
    const known = detected.get(readyKey);
    if (known) {
      setResult({ hands: known, key: readyKey });
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      void runDetection(readyKey, width, height).then((hands) => {
        if (live) setResult({ hands, key: readyKey });
      });
    }, DETECT_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [height, readyKey, width]);

  return result && result.key === readyKey ? result.hands : EMPTY;
}

const EMPTY: readonly DetectedHand[] = [];
