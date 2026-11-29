import { describe, expect, it } from "vitest";

import { mapMarks, mapPoint, nextPhotoName, transformedSize } from "./photo-transform";

describe("photo transform", () => {
  it("turns a point clockwise by 90 degrees", () => {
    // 1600 x 900: the top left corner goes to the top right corner of the 900 x 1600 photo.
    expect(mapPoint([0, 0], 1600, 900, { rotationDeg: 90 })).toEqual([900, 0]);
    expect(mapPoint([1600, 900], 1600, 900, { rotationDeg: 90 })).toEqual([0, 1600]);
    expect(transformedSize(1600, 900, { rotationDeg: 90 })).toEqual([900, 1600]);
  });
  it("flips", () => {
    expect(mapPoint([100, 50], 1600, 900, { flipHorizontal: true })).toEqual([1500, 50]);
    expect(mapPoint([100, 50], 1600, 900, { flipVertical: true })).toEqual([100, 850]);
    expect(mapPoint([100, 50], 1600, 900, { rotationDeg: 180 })).toEqual([1500, 850]);
  });
  it("swaps the edge distances only for a mirror", () => {
    const marks = { base: [10, 10] as const, edgeA: 3, edgeB: 7, joint: [10, 40] as const, thumb: [30, 20] as const };
    expect(mapMarks(marks, 100, 100, { flipHorizontal: true })).toMatchObject({ edgeA: 7, edgeB: 3 });
    expect(mapMarks(marks, 100, 100, { rotationDeg: 90 })).toMatchObject({ edgeA: 3, edgeB: 7 });
  });
  it("names the new photo", () => {
    expect(nextPhotoName("hand.jpg", "jpg")).toBe("hand-v2.jpg");
    expect(nextPhotoName("hand-v2.jpg", "jpg")).toBe("hand-v3.jpg");
  });
});
