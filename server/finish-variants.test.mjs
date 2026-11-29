import { describe, expect, it } from "vitest";

import {
  CONTACT_SHEET_FILE,
  contactSheetLayout,
  FINISH_VALUES,
  finishFileName,
  finishFolderName,
  finishLabel,
  isFinish,
} from "./finish-variants.mjs";

describe("finish variants", () => {
  it("lists the four finishes in sheet order", () => {
    expect(FINISH_VALUES).toEqual(["mercury", "eclipse", "amber", "slate"]);
    expect(finishLabel("amber")).toBe("Amber Gold");
    expect(isFinish("slate")).toBe(true);
    expect(isFinish("gold")).toBe(false);
  });

  it("names the run folder and the files", () => {
    expect(finishFolderName("20261128_101500")).toBe("20261128_101500_finishes");
    expect(FINISH_VALUES.map(finishFileName)).toEqual(["mercury.png", "eclipse.png", "amber.png", "slate.png"]);
    expect(CONTACT_SHEET_FILE).toBe("contact_sheet.png");
    expect(() => finishFileName("../x")).toThrow();
  });

  it("lays out a 2x2 grid with a label strip under each image", () => {
    const layout = contactSheetLayout({ cellWidth: 1200, gap: 32, margin: 48, sourceHeight: 3000, sourceWidth: 4000 });
    expect(layout.cellWidth).toBe(1200);
    expect(layout.cellHeight).toBe(900);
    expect(layout.cells).toHaveLength(4);
    const [a, b, c, d] = layout.cells;
    expect([a.x, a.y]).toEqual([48, 48]);
    expect([b.x, b.y]).toEqual([48 + 1200 + 32, 48]);
    expect(c.x).toBe(48);
    expect(c.y).toBe(48 + 900 + layout.labelHeight + 32);
    expect([d.x, d.y]).toEqual([b.x, c.y]);
    expect(layout.width).toBe(48 * 2 + 1200 * 2 + 32);
    expect(layout.height).toBe(48 * 2 + 2 * (900 + layout.labelHeight) + 32);
    // The label is centred under the image, inside its strip.
    expect(a.labelX).toBe(48 + 600);
    expect(a.labelY).toBeGreaterThan(a.y + a.height);
    expect(a.labelY).toBeLessThan(a.y + a.height + layout.labelHeight);
    // Cells do not overlap and stay inside the sheet.
    for (const cell of layout.cells) {
      expect(cell.x + cell.width).toBeLessThanOrEqual(layout.width - 48);
      expect(cell.y + cell.height + layout.labelHeight).toBeLessThanOrEqual(layout.height - 48);
    }
  });

  it("keeps the aspect ratio and never scales a small image up", () => {
    const portrait = contactSheetLayout({ sourceHeight: 1600, sourceWidth: 900 });
    expect(portrait.cellWidth).toBe(900);
    expect(portrait.cellHeight).toBe(1600);
    const wide = contactSheetLayout({ cellWidth: 1000, sourceHeight: 1000, sourceWidth: 3000 });
    expect(wide.cellHeight).toBe(333);
    expect(() => contactSheetLayout({ sourceHeight: 0, sourceWidth: 10 })).toThrow();
  });
});
