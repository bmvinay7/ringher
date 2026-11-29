import { Plus } from "lucide-react";
import * as React from "react";

import styles from "./ring-strip.module.css";

/**
 * Rings of the photo: one chip for each ring (the active one filled) and an add chip.
 * The number chips show only when the photo has two or more rings. The add chip hides at the limit.
 */
export function RingStrip({
  activeId,
  canAdd,
  onAdd,
  onSelect,
  ringIds,
}: {
  activeId: string;
  canAdd: boolean;
  onAdd: () => void;
  onSelect: (id: string) => void;
  ringIds: readonly string[];
}): React.JSX.Element | null {
  const showChips = ringIds.length >= 2;
  if (!showChips && !canAdd) return null;
  const stopPointer = (event: React.PointerEvent) => event.stopPropagation();
  return (
    <div
      aria-label="Rings"
      className={styles.strip}
      data-ring-keep-selection=""
      data-ring-strip=""
      onPointerDown={stopPointer}
      role="toolbar"
    >
      {showChips
        ? ringIds.map((id, index) => {
            const active = id === activeId;
            return (
              <button
                aria-label={`Ring ${index + 1}`}
                aria-pressed={active}
                className={styles.chip}
                data-ring-chip={id}
                data-state={active ? "on" : undefined}
                key={id}
                onClick={() => onSelect(id)}
                onPointerDown={stopPointer}
                title={active ? `Ring ${index + 1}` : `Select ring ${index + 1}`}
                type="button"
              >
                {index + 1}
              </button>
            );
          })
        : null}
      {canAdd ? (
        <button
          aria-label="Add ring"
          className={styles.chip}
          data-ring-add=""
          onClick={onAdd}
          onPointerDown={stopPointer}
          title="Add a ring"
          type="button"
        >
          <Plus aria-hidden size={14} strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}
