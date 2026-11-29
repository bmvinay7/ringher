// Render all finishes: pure helpers for file names and the contact sheet layout.
// Main (electron/main.mjs) runs the queue and draws the sheet.

/** The four ring finishes, in sheet order. Same values as RING_FINISHES in src/ring/ring-targets.ts. */
export const FINISH_VARIANTS = [
  { label: "Mercury Silver", value: "mercury" },
  { label: "Eclipse Black", value: "eclipse" },
  { label: "Amber Gold", value: "amber" },
  { label: "Slate Titanium", value: "slate" },
];

export const FINISH_VALUES = FINISH_VARIANTS.map((item) => item.value);

export function isFinish(value) {
  return FINISH_VALUES.includes(value);
}

export function finishLabel(value) {
  return FINISH_VARIANTS.find((item) => item.value === value)?.label ?? String(value);
}

/** Name of the run folder: `<timestamp>_finishes`. */
export function finishFolderName(stamp) {
  return `${stamp}_finishes`;
}

/** File name of one finish in the run folder, for example `amber.png`. */
export function finishFileName(finish) {
  if (!isFinish(finish)) throw new Error(`Unknown finish: ${finish}`);
  return `${finish}.png`;
}

export const CONTACT_SHEET_FILE = "contact_sheet.png";

/**
 * Layout of the 2x2 contact sheet. All values are whole pixels.
 * The cell keeps the aspect ratio of the source image (sourceWidth x sourceHeight),
 * scaled so that the cell is `cellWidth` wide (never larger than the source).
 * Below each image there is a strip for the finish name.
 *
 * Returns { width, height, cellWidth, cellHeight, labelHeight, fontSize, cells: [{ x, y, width, height, labelX, labelY }] }.
 * labelX is the centre of the text, labelY its baseline.
 */
export function contactSheetLayout({
  sourceWidth,
  sourceHeight,
  count = 4,
  columns = 2,
  cellWidth = 1200,
  gap = 32,
  margin = 48,
}) {
  if (!(sourceWidth > 0) || !(sourceHeight > 0)) throw new Error("The source size must be positive.");
  const width = Math.max(1, Math.min(Math.round(cellWidth), Math.round(sourceWidth)));
  const height = Math.max(1, Math.round((width * sourceHeight) / sourceWidth));
  const fontSize = Math.max(14, Math.round(width * 0.028));
  const labelHeight = Math.round(fontSize * 2.4);
  const rows = Math.ceil(count / columns);
  const sheetWidth = margin * 2 + columns * width + (columns - 1) * gap;
  const sheetHeight = margin * 2 + rows * (height + labelHeight) + (rows - 1) * gap;
  const cells = [];
  for (let index = 0; index < count; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const x = margin + column * (width + gap);
    const y = margin + row * (height + labelHeight + gap);
    cells.push({
      height,
      labelX: x + Math.round(width / 2),
      labelY: y + height + Math.round(labelHeight * 0.62),
      width,
      x,
      y,
    });
  }
  return { cellHeight: height, cellWidth: width, cells, fontSize, height: sheetHeight, labelHeight, width: sheetWidth };
}
