import { describe, expect, it } from "vitest";

import { appSchema } from "@/app/app-schema";
import { createToolcraftState } from "@/toolcraft/runtime/state/create-template-state";
import { reduceToolcraftControlsCommand } from "@/toolcraft/runtime/state/controls-reducer";

import { addRingCommand, readRings, selectRingCommand } from "./ring-list";
import { RING_TARGETS } from "./ring-targets";

describe("ring list through the real reducer", () => {
  it("keeps rings.doc and the flat values in one undo step", () => {
    let state = createToolcraftState(appSchema);
    const photo = "hand.jpg";
    const add = addRingCommand(state.values, photo);
    if (!add || add.type !== "controls.apply") throw new Error("no add");
    state = reduceToolcraftControlsCommand(state, add);
    expect(readRings(state.values, photo).rings.map((ring) => ring.id)).toEqual(["r1", "r2"]);
    expect(state.values[RING_TARGETS.rings]).toBeDefined();
    state = { ...state, values: { ...state.values, [RING_TARGETS.twist]: 15 } };
    const select = selectRingCommand(state.values, photo, "r1");
    if (!select || select.type !== "controls.apply") throw new Error("no select");
    state = reduceToolcraftControlsCommand(state, select);
    expect(readRings(state.values, photo).active).toBe("r1");
    expect(state.values[RING_TARGETS.twist]).toBe(0);
    const stored = state.values[RING_TARGETS.rings] as { rings: { values: Record<string, unknown> }[] };
    expect(stored.rings[1].values[RING_TARGETS.twist]).toBe(15);
    expect(state.history.undo.at(-1)?.label).toBe("Select ring");
  });
});
