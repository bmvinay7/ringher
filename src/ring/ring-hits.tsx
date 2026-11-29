import * as React from "react";

import { useToolcraftSelector } from "@/toolcraft/runtime/react";

import type { CameraSpec } from "./pose";
import styles from "./ring-canvas.module.css";
import { ringHitRadius, type HandDot } from "./ring-hit-rules";
import type { RingSceneEntry, StoredMarks } from "./ring-state";

/**
 * Click targets of the inactive rings and the dots of detected hands.
 * - Click an inactive ring: it becomes the active ring, with its gizmo selected.
 * - Click a dot: the ring goes on that hand (the empty active ring takes the marks, else a new ring).
 */
export function RingHits({
  camera,
  dots,
  onDot,
  onSelect,
  rings,
  worldPerPhotoPx,
}: {
  camera: CameraSpec;
  dots: readonly HandDot[];
  onDot: (marks: StoredMarks) => void;
  onSelect: (id: string) => void;
  rings: readonly RingSceneEntry[];
  worldPerPhotoPx: number;
}): React.JSX.Element | null {
  const zoom = useToolcraftSelector((state) => state.canvas.zoom / 100);
  const unit = 1 / Math.max(1e-6, worldPerPhotoPx * zoom);
  const targets = rings.filter((ring) => !ring.active && ring.pose);
  if (targets.length === 0 && dots.length === 0) return null;

  const press = (event: React.PointerEvent<SVGElement>, action: () => void) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    action();
  };

  return (
    <svg className={styles.overlay} data-ring-hits="" viewBox={`0 0 ${camera.width} ${camera.height}`}>
      {targets.map((ring) => {
        const pose = ring.pose;
        if (!pose) return null;
        const [cx, cy] = pose.projected.holeCentre;
        return (
          <circle
            className={styles.ringHit}
            cx={cx}
            cy={cy}
            data-ring-gizmo="hit"
            data-ring-hit={ring.id}
            data-toolcraft-canvas-handle=""
            key={ring.id}
            onPointerDown={(event) => press(event, () => onSelect(ring.id))}
            r={ringHitRadius(pose.fingerWidthPx, unit)}
            strokeDasharray={`${6 * unit} ${4 * unit}`}
            strokeWidth={1.5 * unit}
          >
            <title>{`Select ring ${rings.indexOf(ring) + 1}`}</title>
          </circle>
        );
      })}
      {dots.map((dot) => (
        <circle
          className={styles.handDot}
          cx={dot.point[0]}
          cy={dot.point[1]}
          data-hand-dot={dot.index}
          data-ring-gizmo="dot"
          data-toolcraft-canvas-handle=""
          key={dot.index}
          onPointerDown={(event) => press(event, () => onDot(dot.marks))}
          r={6 * unit}
          strokeWidth={1.5 * unit}
        >
          <title>Put a ring on this finger</title>
        </circle>
      ))}
    </svg>
  );
}
