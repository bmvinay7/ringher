import { fingerImageFrame, type Vec2 } from "./pose";

/**
 * Quiet checks for the finger marks. Each check only fires on marks that
 * cannot be right, so a good set of marks never shows a warning.
 */
export type MarksWarning = "axis" | "thumb" | "edges";

export type MarksCheckInput = Readonly<{
  base: Vec2 | null;
  joint: Vec2 | null;
  thumb: Vec2 | null;
  /** Edge distances from the axis at the station, photo px. */
  edgeA: number | null;
  edgeB: number | null;
  /** Station along base to joint, 0 to 1. */
  station: number;
}>;

export type MarksCheck = Readonly<Partial<Record<MarksWarning, string>>>;

/**
 * The lower finger segment is longer than it is wide. A base to joint line
 * shorter than the marked width usually crosses the finger.
 */
export const AXIS_MIN_LENGTH_PER_WIDTH = 1;
/** A thumb mark closer to the axis than this part of the edge distance sits on the finger. */
export const THUMB_MIN_EDGE_FRACTION = 0.8;
/** One edge handle this many times farther from the axis than the other is not on the edges. */
export const EDGE_MAX_RATIO = 2.5;

export const MARKS_MESSAGES: Readonly<Record<MarksWarning, string>> = {
  axis: "This line should run along the finger, from the knuckle to the first joint.",
  edges: "The two square handles should sit on the two edges of the finger.",
  thumb: "This mark should sit beside the finger on the thumb side, not on the finger.",
};

export function checkMarks(input: MarksCheckInput): MarksCheck {
  const { base, joint, thumb, edgeA, edgeB } = input;
  if (!base || !joint) return {};
  const result: Partial<Record<MarksWarning, string>> = {};
  const { length, normal } = fingerImageFrame({ base, joint });
  const station: Vec2 = [
    base[0] + (joint[0] - base[0]) * input.station,
    base[1] + (joint[1] - base[1]) * input.station,
  ];

  // Only the user's own edge handles count. The default width is always narrow.
  if (edgeA !== null && edgeB !== null && edgeA > 0 && edgeB > 0) {
    if (length < AXIS_MIN_LENGTH_PER_WIDTH * (edgeA + edgeB)) result.axis = MARKS_MESSAGES.axis;
    if (Math.max(edgeA, edgeB) > EDGE_MAX_RATIO * Math.min(edgeA, edgeB)) result.edges = MARKS_MESSAGES.edges;
    if (thumb) {
      const signed = (thumb[0] - station[0]) * normal[0] + (thumb[1] - station[1]) * normal[1];
      const edge = signed >= 0 ? edgeA : edgeB;
      if (Math.abs(signed) < THUMB_MIN_EDGE_FRACTION * edge) result.thumb = MARKS_MESSAGES.thumb;
    }
  }
  return result;
}
