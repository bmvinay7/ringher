import { describe, expect, it } from "vitest";

import { checkMarks, MARKS_MESSAGES, type MarksCheckInput } from "./marks-check";
import type { Vec2 } from "./pose";

const STATION = 0.5;

function symmetric(base: Vec2, joint: Vec2, thumb: Vec2, width: number): MarksCheckInput {
  return { base, edgeA: width / 2, edgeB: width / 2, joint, station: STATION, thumb };
}

describe("checkMarks", () => {
  it("warns on the wrong marks of test photo A (short line across the finger)", () => {
    const result = checkMarks({
      base: [822.9, 230.2],
      edgeA: 40.2,
      edgeB: 30.9,
      joint: [854.3, 183.0],
      station: STATION,
      thumb: [883.3, 306.2],
    });
    expect(result.axis).toBe(MARKS_MESSAGES.axis);
  });

  it("does not warn on the correct marks of test photo A", () => {
    expect(checkMarks(symmetric([935, 352], [840, 252], [905, 250], 54))).toEqual({});
  });

  it("does not warn on the known-good marks of test photo B", () => {
    const station: Vec2 = [804.15, 506.93];
    const dir: Vec2 = [-0.0714, 0.9974];
    const base: Vec2 = [station[0] - dir[0] * 55, station[1] - dir[1] * 55];
    const joint: Vec2 = [station[0] + dir[0] * 55, station[1] + dir[1] * 55];
    expect(checkMarks(symmetric(base, joint, [station[0] + 95, station[1]], 57.75))).toEqual({});
  });

  it("warns when the thumb mark sits on the finger", () => {
    const result = checkMarks(symmetric([935, 352], [840, 252], [890, 300], 54));
    expect(result.thumb).toBe(MARKS_MESSAGES.thumb);
    expect(result.axis).toBeUndefined();
  });

  it("warns when one edge handle is far from symmetric", () => {
    const result = checkMarks({ ...symmetric([935, 352], [840, 252], [905, 250], 54), edgeA: 8, edgeB: 46 });
    expect(result.edges).toBe(MARKS_MESSAGES.edges);
  });

  it("stays quiet while marks or edge handles are missing", () => {
    expect(checkMarks({ base: [822.9, 230.2], edgeA: null, edgeB: null, joint: [854.3, 183.0], station: STATION, thumb: null })).toEqual({});
    expect(checkMarks({ base: null, edgeA: 20, edgeB: 20, joint: null, station: STATION, thumb: null })).toEqual({});
  });
});
