import { describe, expect, it } from "vitest";

import {
  jobTimeLimitMs,
  MAX_RINGS,
  readJobPoses,
  ringCentre,
  ringFolderName,
  ringLabel,
  ringOrder,
  ringProgress,
  ringStage,
} from "./multi-ring.mjs";

const pose = (x, y, res = [1600, 900]) => ({
  res,
  ring_cad_to_camera_matrix_colmajor: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -600, 1],
  solve: { projected: { hole_centre: [x, y] } },
});

describe("multi ring job input", () => {
  it("keeps the present single pose job", () => {
    const one = pose(10, 20);
    expect(readJobPoses({ pose: one })).toEqual({ multi: false, poses: [one] });
    expect(readJobPoses({ poses: [one] })).toEqual({ multi: false, poses: [one] });
    expect(readJobPoses({})).toEqual({ error: "The photo and the pose are required." });
    expect(readJobPoses({ pose: {} }).error).toBe("The photo and the pose are required.");
  });

  it("reads 2 to 6 poses and prefers poses over pose", () => {
    const list = [pose(1, 1), pose(2, 2)];
    expect(readJobPoses({ pose: pose(9, 9), poses: list })).toEqual({ multi: true, poses: list });
    const six = Array.from({ length: MAX_RINGS }, (_, i) => pose(i, i));
    expect(readJobPoses({ poses: six }).poses).toHaveLength(6);
  });

  it("refuses 0 rings, more than 6 rings and damaged poses with a clear message", () => {
    expect(readJobPoses({ poses: [] }).error).toBe("The job has no ring. Send 1 to 6 ring poses.");
    expect(readJobPoses({ poses: Array.from({ length: 7 }, () => pose(1, 1)) }).error).toBe(
      "The job has 7 rings. One photo can have 6 rings or fewer.",
    );
    expect(readJobPoses({ poses: "x" }).error).toMatch(/must be a list/u);
    expect(readJobPoses({ poses: [pose(1, 1), {}] }).error).toBe("Ring pose 2 of 2 has no ring matrix.");
    const noCentre = { ...pose(1, 1), solve: {} };
    expect(readJobPoses({ poses: [pose(1, 1), noCentre] }).error).toMatch(/Ring pose 2 of 2 has no ring centre/u);
    expect(readJobPoses({ poses: [pose(1, 1), pose(2, 2, [800, 600])] }).error).toBe(
      "Ring pose 2 is for 800 x 600 px, but ring pose 1 is for 1600 x 900 px.",
    );
  });
});

describe("multi ring order and names", () => {
  it("orders by ring centre y, then x, then request order", () => {
    const poses = [pose(500, 700), pose(900, 100), pose(100, 100), pose(300, 400), pose(100, 100)];
    expect(ringOrder(poses)).toEqual([2, 4, 1, 3, 0]);
    expect(ringOrder([pose(5, 5)])).toEqual([0]);
    expect(ringCentre(pose(3.5, 4))).toEqual([3.5, 4]);
    expect(ringCentre({})).toBeNull();
  });

  it("names the ring folders ring_1 to ring_6", () => {
    expect([1, 2, 6].map(ringFolderName)).toEqual(["ring_1", "ring_2", "ring_6"]);
    expect(() => ringFolderName(0)).toThrow();
    expect(() => ringFolderName(7)).toThrow();
    expect(() => ringFolderName(1.5)).toThrow();
  });

  it("keeps the single ring stage and progress, and slices them for many rings", () => {
    expect(ringStage(1, 1, "Composite")).toBe("Composite");
    expect(ringStage(2, 3, "Composite")).toBe("Ring 2 of 3: Composite");
    expect(ringProgress(1, 1, 0.74)).toBe(0.74);
    expect(ringProgress(1, 2, 0)).toBe(0);
    expect(ringProgress(2, 2, 0.5)).toBe(0.75);
    expect(ringProgress(2, 2, 2)).toBe(1);
    expect(ringLabel(2, 3, pose(812.4, 455.6))).toBe("Ring 2 of 3 (at 812, 456 px)");
  });

  it("scales the wait limit with the ring count", () => {
    expect(jobTimeLimitMs(1)).toBe(10 * 60 * 1000);
    expect(jobTimeLimitMs(3)).toBe(30 * 60 * 1000);
    expect(jobTimeLimitMs(9)).toBe(60 * 60 * 1000);
    expect(jobTimeLimitMs(2, 9 * 60 * 1000)).toBe(18 * 60 * 1000);
  });
});
