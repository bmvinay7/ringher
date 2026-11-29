import { Check, Minus, Paintbrush, Pipette, SquareSplitHorizontal } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";

import { useToolcraftDispatch, useToolcraftSelector } from "@/toolcraft/runtime/react";

import { lookShortcut, lookSourceFromTitle, shouldEndCompare, shouldStartCompare } from "./compare-keys";
import styles from "./compare-look-bar.module.css";
import {
  buildLookClipboard,
  LOOK_CLIPBOARD_KEY,
  lookPatch,
  readLookClipboard,
  writeLookClipboard,
} from "./look-clipboard";

/** How long a button shows its done state, ms. */
const FLASH_MS = 1000;
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD = isMac ? "⌘" : "Ctrl+";
const SHIFT = isMac ? "⇧" : "Shift+";

type Flash = Readonly<{ button: "copy" | "paste"; result: "done" | "none" }>;

/** True while any pointer button is down on the page: a drag can be active. */
function usePointerDownRef(): React.RefObject<boolean> {
  const ref = React.useRef(false);
  React.useEffect(() => {
    const down = new Set<number>();
    const onDown = (event: PointerEvent) => {
      down.add(event.pointerId);
      ref.current = true;
    };
    const onUp = (event: PointerEvent) => {
      down.delete(event.pointerId);
      ref.current = down.size > 0;
    };
    const clear = () => {
      down.clear();
      ref.current = false;
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("blur", clear);
    };
  }, []);
  return ref;
}

/** The name the clipboard says it came from: the project name, or the photo name. */
function lookSourceName(photoName: string): string {
  return lookSourceFromTitle(typeof document === "undefined" ? "" : document.title, photoName);
}

/**
 * Before / after compare and copy look, paste look.
 * - Hold the backslash key, or hold the pointer on the compare button: only the photo shows.
 * - Cmd+Shift+C copies the look. Cmd+Shift+V pastes it (one undo step).
 * The buttons sit in the top-left corner of the canvas viewport, so they keep their size at any zoom.
 * They sit below the 28 px window drag strip and the traffic lights of the Mac app.
 */
export function CompareLookBar({
  canCompare,
  children,
  comparing,
  onCompareChange,
  photoName,
}: {
  canCompare: boolean;
  /** Shown beside the bar in the same corner row (the ring strip). */
  children?: React.ReactNode;
  comparing: boolean;
  onCompareChange: (on: boolean) => void;
  photoName: string;
}): React.JSX.Element {
  const dispatch = useToolcraftDispatch();
  const values = useToolcraftSelector((state) => state.values);
  const anchorRef = React.useRef<HTMLSpanElement | null>(null);
  const [host, setHost] = React.useState<HTMLElement | null>(null);
  const [hasClip, setHasClip] = React.useState(() => readLookClipboard() !== null);
  const [flash, setFlash] = React.useState<Flash | null>(null);
  const [status, setStatus] = React.useState("");
  const pointerDownRef = usePointerDownRef();
  const latest = React.useRef({ canCompare, onCompareChange, photoName, values });
  latest.current = { canCompare, onCompareChange, photoName, values };

  // The canvas viewport: the bar stays in its corner at every zoom and pan.
  React.useLayoutEffect(() => {
    setHost(anchorRef.current?.closest<HTMLElement>('[data-slot="toolcraft-runtime-canvas"]') ?? null);
  }, []);

  // Paste is on only when the clipboard holds a look. Another project can fill it at any time.
  React.useEffect(() => {
    const refresh = () => setHasClip(readLookClipboard() !== null);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === LOOK_CLIPBOARD_KEY) refresh();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  React.useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => {
      setFlash(null);
      setStatus("");
    }, FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const copyLook = React.useCallback(() => {
    const { photoName: name, values: current } = latest.current;
    const ok = writeLookClipboard(buildLookClipboard(current, lookSourceName(name)));
    setHasClip(readLookClipboard() !== null);
    setFlash({ button: "copy", result: ok ? "done" : "none" });
    setStatus(ok ? "Look copied" : "Look not copied");
  }, []);

  const pasteLook = React.useCallback(() => {
    const clip = readLookClipboard();
    setHasClip(clip !== null);
    if (!clip) return;
    const current = latest.current.values;
    const patch = lookPatch(clip, current);
    const count = Object.keys(patch.values).length;
    if (count === 0) {
      setFlash({ button: "paste", result: "none" });
      setStatus("No look values to paste");
      return;
    }
    // One batch: one undo step and one autosave. Only look values are written.
    dispatch({ label: "Paste look", type: "controls.apply", values: { ...patch.values } });
    setFlash({ button: "paste", result: "done" });
    setStatus("Look pasted");
  }, [dispatch]);

  // Keys: hold backslash to compare. Cmd+Shift+C and Cmd+Shift+V copy and paste the look.
  React.useEffect(() => {
    let keyCompare = false;
    const stop = () => {
      if (!keyCompare) return;
      keyCompare = false;
      latest.current.onCompareChange(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const focus = document.activeElement ?? (event.target as Element | null);
      const shortcut = lookShortcut(event, focus as HTMLElement | null);
      if (shortcut) {
        event.preventDefault();
        if (shortcut === "copy") copyLook();
        else pasteLook();
        return;
      }
      if (event.repeat && keyCompare) {
        event.preventDefault();
        return;
      }
      if (!latest.current.canCompare) return;
      if (!shouldStartCompare(event, { pointerDown: pointerDownRef.current, target: focus as HTMLElement | null })) return;
      event.preventDefault();
      keyCompare = true;
      latest.current.onCompareChange(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (keyCompare && shouldEndCompare(event)) stop();
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") stop();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", onHidden);
      stop();
    };
  }, [copyLook, pasteLook, pointerDownRef]);

  // The compare button works while the pointer is held down on it.
  const pressCompare = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (event.button !== 0 || !canCompare) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A scripted pointer cannot be captured.
    }
    onCompareChange(true);
  };
  const releaseCompare = () => onCompareChange(false);
  // Keyboard users hold Space or Enter on the focused button.
  const keyCompare = (event: React.KeyboardEvent<HTMLButtonElement>, on: boolean) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (on && (event.repeat || !canCompare)) return;
    onCompareChange(on);
  };
  const stopPointer = (event: React.PointerEvent) => event.stopPropagation();

  const icon = (button: Flash["button"], idle: React.ReactNode) => {
    if (flash?.button !== button) return idle;
    return flash.result === "done" ? <Check aria-hidden size={15} strokeWidth={2} /> : <Minus aria-hidden size={15} strokeWidth={2} />;
  };

  const bar = (
    <div className={styles.row}>
    <div className={styles.bar} data-ring-compare-bar="" data-ring-keep-selection="" onPointerDown={stopPointer}>
      <button
        aria-label="Compare with the photo (hold)"
        aria-pressed={comparing}
        className={styles.button}
        data-ring-compare-button=""
        data-state={comparing ? "on" : undefined}
        disabled={!canCompare}
        onKeyDown={(event) => keyCompare(event, true)}
        onKeyUp={(event) => keyCompare(event, false)}
        onLostPointerCapture={releaseCompare}
        onPointerCancel={releaseCompare}
        onPointerDown={pressCompare}
        onPointerUp={releaseCompare}
        title="Hold to see the photo only (\)"
        type="button"
      >
        <SquareSplitHorizontal aria-hidden size={15} strokeWidth={1.75} />
      </button>
      <button
        aria-label="Copy look"
        className={styles.button}
        data-ring-copy-look=""
        data-state={flash?.button === "copy" ? flash.result : undefined}
        onClick={copyLook}
        onPointerDown={stopPointer}
        title={`Copy look (${MOD}${SHIFT}C)`}
        type="button"
      >
        {icon("copy", <Pipette aria-hidden size={15} strokeWidth={1.75} />)}
      </button>
      <button
        aria-label="Paste look"
        className={styles.button}
        data-ring-paste-look=""
        data-state={flash?.button === "paste" ? flash.result : undefined}
        disabled={!hasClip}
        onClick={pasteLook}
        onPointerDown={stopPointer}
        title={hasClip ? `Paste look (${MOD}${SHIFT}V)` : "Paste look: copy a look first"}
        type="button"
      >
        {icon("paste", <Paintbrush aria-hidden size={15} strokeWidth={1.75} />)}
      </button>
      <span aria-live="polite" className={styles.status} role="status">
        {status}
      </span>
    </div>
    {children}
    </div>
  );

  return (
    <>
      <span hidden ref={anchorRef} />
      {host ? createPortal(bar, host) : bar}
    </>
  );
}
