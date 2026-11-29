import * as React from "react";

import { PlusIcon, TrashIcon } from "@phosphor-icons/react";

import type { ToolcraftCustomControlRendererProps } from "@/toolcraft/runtime/react";
import { useToolcraftDispatch, useToolcraftSelector } from "@/toolcraft/runtime/react";
import { Button, Input, ScrollFade, toast } from "@/toolcraft/ui";

import { getBridge, type RingFitterBridge, type ScreenSummary } from "./host";
import { RING_TARGETS } from "./ring-targets";
import styles from "./screen-library.module.css";
import { customScreenId, SCREEN_CUSTOM_PREFIX, SCREEN_OFF, SCREEN_UIS } from "./screen-ui";

/**
 * Screens library. A thumbnail grid in the panel:
 * "Off", the built-in screens, a "+" tile, then the screens of the user, newest first.
 * - Click a tile (or Enter / Space) to put that screen on the ring (`screen.ui`).
 * - Arrow keys, Home and End move between tiles. The grid is one Tab stop.
 * - Drop image files anywhere on the library to add them. "+" opens the native Open dialog.
 * - Library screens: double-click the name (or F2) to rename; the trash button
 *   (or Delete) asks in the panel before the image moves to the Trash.
 * Without the Mac app (plain browser) only "Off" and the built-in screens show.
 */

type TileKind = "off" | "builtin" | "add" | "library" | "missing";

type Tile = Readonly<{
  key: string;
  kind: TileKind;
  /** Value written to `screen.ui`; empty for the "+" tile. */
  value: string;
  label: string;
  src: string | null;
  /** Library id for library and missing tiles. */
  screenId?: string;
}>;

const OFF_TILE: Tile = { key: "off", kind: "off", label: "Off", src: null, value: SCREEN_OFF };
const ADD_TILE: Tile = { key: "add", kind: "add", label: "Add screens", src: null, value: "" };
const BUILT_IN_TILES: readonly Tile[] = SCREEN_UIS.map((screen) => ({
  key: screen.id,
  kind: "builtin",
  label: screen.label,
  src: `${import.meta.env.BASE_URL}ring/ui/${screen.file}`,
  value: screen.id,
}));
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|heic|heif)$/iu;

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // Electron adds "Error invoking remote method '...': Error: " before the main process message.
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, "");
}

function hasFiles(event: React.DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes("Files");
}

/** Number of grid columns as the browser laid them out. */
function columnCount(grid: HTMLElement | null): number {
  if (!grid) return 1;
  const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length;
  return Math.max(1, columns);
}

function useLibrary(bridge: RingFitterBridge | null) {
  const [screens, setScreens] = React.useState<readonly ScreenSummary[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  /** Thumbnails stay known after a remove, so the active screen keeps its picture. */
  const knownThumbs = React.useRef(new Map<string, ScreenSummary>());

  const refresh = React.useCallback(async () => {
    if (!bridge?.listScreens) return;
    try {
      const list = await bridge.listScreens();
      for (const screen of list) knownThumbs.current.set(screen.id, screen);
      setScreens(list);
    } catch (error) {
      toast.error(`The screens library did not load: ${errorText(error)}`);
    } finally {
      setLoaded(true);
    }
  }, [bridge]);

  React.useEffect(() => {
    void refresh();
    if (!bridge?.onCommand) return undefined;
    return bridge.onCommand((command) => {
      if (command.type === "screens-changed") void refresh();
    });
  }, [bridge, refresh]);

  return { knownThumbs, loaded, refresh, screens, setScreens };
}

export function ScreenLibraryControl(
  _props: Partial<ToolcraftCustomControlRendererProps>,
): React.JSX.Element {
  const bridge = React.useMemo(() => getBridge(), []);
  const hasLibrary = Boolean(bridge?.listScreens);
  const dispatch = useToolcraftDispatch();
  const rawValue = useToolcraftSelector((state) => state.values[RING_TARGETS.screenUi]);
  const fit = useToolcraftSelector((state) => state.values[RING_TARGETS.screenFit]);
  const active = typeof rawValue === "string" && rawValue ? rawValue : SCREEN_OFF;
  const { knownThumbs, loaded, refresh, screens, setScreens } = useLibrary(bridge);

  const [focusKey, setFocusKey] = React.useState<string | null>(null);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [draftName, setDraftName] = React.useState("");
  const [confirmId, setConfirmId] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const gridRef = React.useRef<HTMLDivElement | null>(null);
  const tileRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const confirmRef = React.useRef<HTMLButtonElement | null>(null);

  const tiles = React.useMemo<readonly Tile[]>(() => {
    const list: Tile[] = [OFF_TILE, ...BUILT_IN_TILES];
    if (!hasLibrary) return list;
    list.push(ADD_TILE);
    const activeCustom = customScreenId(active);
    if (activeCustom && loaded && !screens.some((screen) => screen.id === activeCustom)) {
      // The project keeps its own copy of a screen that left the library.
      list.push({
        key: `missing-${activeCustom}`,
        kind: "missing",
        label: "Project copy",
        screenId: activeCustom,
        src: knownThumbs.current.get(activeCustom)?.thumb ?? null,
        value: active,
      });
    }
    for (const screen of screens) {
      list.push({
        key: `custom-${screen.id}`,
        kind: "library",
        label: screen.name,
        screenId: screen.id,
        src: screen.thumb,
        value: `${SCREEN_CUSTOM_PREFIX}${screen.id}`,
      });
    }
    return list;
  }, [active, hasLibrary, knownThumbs, loaded, screens]);

  const activeKey = tiles.find((tile) => tile.value === active)?.key ?? OFF_TILE.key;
  const rovingKey = focusKey && tiles.some((tile) => tile.key === focusKey) ? focusKey : activeKey;
  const confirmScreen = confirmId ? screens.find((screen) => screen.id === confirmId) ?? null : null;

  const focusTile = React.useCallback((key: string) => {
    setFocusKey(key);
    const element = tileRefs.current.get(key);
    element?.focus();
    element?.scrollIntoView({ block: "nearest" });
  }, []);

  const apply = React.useCallback(
    (value: string) => {
      if (value === active) return;
      dispatch({ label: "Screen", target: RING_TARGETS.screenUi, type: "controls.setValue", value });
    },
    [active, dispatch],
  );

  /** After an add: refresh, put the newest added screen on the ring and focus it. */
  const afterAdd = React.useCallback(
    async (ids: readonly string[]) => {
      if (ids.length === 0) return;
      await refresh();
      const id = ids[ids.length - 1];
      apply(`${SCREEN_CUSTOM_PREFIX}${id}`);
      window.requestAnimationFrame(() => focusTile(`custom-${id}`));
    },
    [apply, focusTile, refresh],
  );

  const addWith = React.useCallback(
    async (work: () => Promise<readonly string[]>) => {
      if (adding) return;
      setAdding(true);
      try {
        await afterAdd(await work());
      } catch (error) {
        toast.error(`The screens were not added: ${errorText(error)}`);
      } finally {
        setAdding(false);
      }
    },
    [adding, afterAdd],
  );

  const addFromDialog = React.useCallback(() => {
    const open = bridge?.addScreensDialog;
    if (open) void addWith(() => open());
  }, [addWith, bridge]);

  const startRename = React.useCallback((tile: Tile) => {
    if (tile.kind !== "library") return;
    setConfirmId(null);
    setRenaming(tile.screenId ?? null);
    setDraftName(tile.label);
  }, []);

  const finishRename = React.useCallback(
    async (commit: boolean) => {
      const id = renaming;
      if (!id) return;
      setRenaming(null);
      const name = draftName.replace(/\s+/gu, " ").trim();
      const before = screens.find((screen) => screen.id === id);
      window.requestAnimationFrame(() => focusTile(`custom-${id}`));
      if (!commit || !name || !before || name === before.name || !bridge?.renameScreen) return;
      setScreens((list) => list.map((screen) => (screen.id === id ? { ...screen, name } : screen)));
      try {
        await bridge.renameScreen(id, name);
      } catch (error) {
        toast.error(`The screen was not renamed: ${errorText(error)}`);
        void refresh();
      }
    },
    [bridge, draftName, focusTile, refresh, renaming, screens, setScreens],
  );

  const askRemove = React.useCallback((tile: Tile) => {
    if (tile.kind !== "library" || !tile.screenId) return;
    setRenaming(null);
    setConfirmId(tile.screenId);
  }, []);

  React.useEffect(() => {
    if (confirmId) confirmRef.current?.focus();
  }, [confirmId]);

  const cancelRemove = React.useCallback(() => {
    const id = confirmId;
    setConfirmId(null);
    if (id) window.requestAnimationFrame(() => focusTile(`custom-${id}`));
  }, [confirmId, focusTile]);

  const confirmRemove = React.useCallback(async () => {
    const id = confirmId;
    if (!id || !bridge?.removeScreen) return;
    setConfirmId(null);
    const index = tiles.findIndex((tile) => tile.screenId === id && tile.kind === "library");
    const neighbour = tiles[index + 1]?.kind === "library" ? tiles[index + 1] : tiles[index - 1];
    setScreens((list) => list.filter((screen) => screen.id !== id));
    try {
      await bridge.removeScreen(id);
    } catch (error) {
      toast.error(`The screen was not removed: ${errorText(error)}`);
    }
    void refresh();
    if (neighbour) window.requestAnimationFrame(() => focusTile(neighbour.key));
  }, [bridge, confirmId, focusTile, refresh, setScreens, tiles]);

  const onTileKeyDown = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, tile: Tile, index: number) => {
      const columns = columnCount(gridRef.current);
      const moves: Record<string, number> = {
        ArrowDown: columns,
        ArrowLeft: -1,
        ArrowRight: 1,
        ArrowUp: -columns,
        End: tiles.length,
        Home: -tiles.length,
      };
      const move = moves[event.key];
      if (move !== undefined) {
        event.preventDefault();
        const next = Math.min(tiles.length - 1, Math.max(0, index + move));
        focusTile(tiles[next].key);
        return;
      }
      if (event.key === "F2") {
        event.preventDefault();
        startRename(tile);
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        askRemove(tile);
      } else if (event.key === "Escape" && confirmId) {
        event.preventDefault();
        cancelRemove();
      }
    },
    [askRemove, cancelRemove, confirmId, focusTile, startRename, tiles],
  );

  const onDragOver = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasLibrary || !hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      if (!dragging) setDragging(true);
    },
    [dragging, hasLibrary],
  );

  const onDragLeave = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    setDragging(false);
  }, []);

  const onDrop = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!hasLibrary || !hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      const files = Array.from(event.dataTransfer.files).filter(
        (file) => file.type.startsWith("image/") || IMAGE_EXTENSION.test(file.name),
      );
      const addFiles = bridge?.addScreensFromFiles;
      if (files.length === 0) {
        toast.error("Drop PNG, JPEG, WebP or HEIC images to add screens.");
        return;
      }
      if (addFiles) void addWith(() => addFiles(files));
    },
    [addWith, bridge, hasLibrary],
  );

  const fitClass = fit === "fit" ? styles.imageFit : styles.imageFill;

  return (
    <div
      className={styles.root}
      data-dragging={dragging ? "true" : undefined}
      onDragEnter={onDragOver}
      onDragLeave={onDragLeave}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <ScrollFade className={styles.viewport} scrollBoundaryBehavior="chain">
        <div aria-label="Ring screens" className={styles.grid} ref={gridRef} role="group">
          {tiles.map((tile, index) => {
            const isActive = tile.key === activeKey && tile.kind !== "add";
            const isRenaming = tile.kind === "library" && tile.screenId === renaming;
            return (
              <div className={styles.cell} key={tile.key}>
                <button
                  aria-busy={tile.kind === "add" && adding ? true : undefined}
                  aria-label={tile.kind === "add" ? "Add screens" : `${tile.label}${isActive ? ", on the ring" : ""}`}
                  aria-pressed={tile.kind === "add" ? undefined : isActive}
                  className={styles.tile}
                  data-active={isActive ? "true" : undefined}
                  data-kind={tile.kind}
                  disabled={tile.kind === "add" && adding}
                  onClick={() => (tile.kind === "add" ? addFromDialog() : apply(tile.value))}
                  onFocus={() => setFocusKey(tile.key)}
                  onKeyDown={(event) => onTileKeyDown(event, tile, index)}
                  ref={(element) => {
                    if (element) tileRefs.current.set(tile.key, element);
                    else tileRefs.current.delete(tile.key);
                  }}
                  tabIndex={tile.key === rovingKey ? 0 : -1}
                  title={tile.kind === "add" ? "Add screens (PNG, JPEG, WebP, HEIC)" : tile.label}
                  type="button"
                >
                  {tile.src ? (
                    <img alt="" className={`${styles.image} ${fitClass}`} draggable={false} src={tile.src} />
                  ) : null}
                  {tile.kind === "off" ? <span className={styles.glyphText}>Off</span> : null}
                  {tile.kind === "add" ? (
                    adding ? (
                      <span className={styles.glyphText}>Adding</span>
                    ) : (
                      <PlusIcon aria-hidden className={styles.glyph} weight="regular" />
                    )
                  ) : null}
                </button>
                {tile.kind === "library" && !isRenaming ? (
                  <Button
                    aria-label={`Remove ${tile.label}`}
                    className={styles.remove}
                    onClick={() => askRemove(tile)}
                    size="icon-xs"
                    tabIndex={-1}
                    title="Remove from the library"
                    type="button"
                    variant="secondary"
                  >
                    <TrashIcon aria-hidden />
                  </Button>
                ) : null}
                {isRenaming ? (
                  <Input
                    aria-label="Screen name"
                    autoFocus
                    className={styles.nameInput}
                    maxLength={120}
                    onBlur={() => void finishRename(true)}
                    onChange={(event) => setDraftName(event.target.value)}
                    onFocus={(event) => event.target.select()}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void finishRename(true);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        void finishRename(false);
                      }
                    }}
                    size="sm"
                    value={draftName}
                  />
                ) : (
                  <span
                    className={styles.name}
                    data-active={isActive ? "true" : undefined}
                    onDoubleClick={() => startRename(tile)}
                    title={tile.kind === "library" ? `${tile.label} (double-click to rename)` : tile.label}
                  >
                    {tile.kind === "add" ? "Add" : tile.label}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </ScrollFade>

      {confirmScreen ? (
        <div aria-live="polite" className={styles.confirm} role="group" aria-label="Remove screen">
          <p className={styles.confirmText}>
            Remove “{confirmScreen.name}” from the library? The image moves to the Trash. Projects that use it keep
            their copy.
          </p>
          <div className={styles.confirmActions}>
            <Button onClick={cancelRemove} size="sm" type="button" variant="outline">
              Cancel
            </Button>
            <Button
              onClick={() => void confirmRemove()}
              onKeyDown={(event) => {
                if (event.key === "Escape") cancelRemove();
              }}
              ref={confirmRef}
              size="sm"
              type="button"
              variant="destructive-outline"
            >
              Remove
            </Button>
          </div>
        </div>
      ) : null}

      {!hasLibrary ? (
        <p className={styles.note}>Your own screens need the RingHer Mac app.</p>
      ) : loaded && screens.length === 0 ? (
        <p className={styles.note}>Drop images here, or press + to add your own screens.</p>
      ) : null}

      {dragging ? (
        <div aria-hidden className={styles.dropOverlay}>
          <span>Drop to add screens</span>
        </div>
      ) : null}
    </div>
  );
}
