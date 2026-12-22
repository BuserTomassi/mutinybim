/**
 * @jest-environment node
 *
 * A door or window names only its wall, not a level. The 3D export must stand it on that wall's floor: the Showcase's
 * upstairs doors and windows once came out on the ground floor.
 */
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { createShowcaseDemoModel } from "../src/seed";

function openingsOn(model: ModelState, levelId: string): string[] {
  return Object.values(model.elements).flatMap((el) => {
    if (el.kind !== "opening") return [];
    const wall = model.elements[el.hostId];
    return wall?.kind === "wall" && wall.placement?.kind === "line" && wall.placement.levelId === levelId ? [el.id as string] : [];
  });
}

describe("opening height in the 3D export", () => {
  const model = createShowcaseDemoModel("opening-export-level");

  it.each(["L1", "L2"])("stands each %s door and window inside its own wall's height", (levelId) => {
    const ids = openingsOn(model, levelId);
    expect(ids.length).toBeGreaterThan(5);
    const level = model.elements[levelId];
    if (level?.kind !== "level") throw new Error(`Missing level ${levelId}`);
    const { nodes } = extractExportScene(model, { kind: "elements", ids: ids.map(asElementId) });
    const drawn = nodes.filter((node) => ids.includes(node.id));
    expect(drawn.length).toBeGreaterThan(5);
    for (const node of drawn) {
      const opening = model.elements[node.id];
      const wall = opening?.kind === "opening" ? model.elements[opening.hostId] : undefined;
      if (wall?.kind !== "wall") throw new Error(`${node.id} has no wall`);
      let low = Infinity, high = -Infinity;
      for (let i = 2; i < node.positions.length; i += 3) {
        low = Math.min(low, node.positions[i]!);
        high = Math.max(high, node.positions[i]!);
      }
      expect({ id: node.id, ok: low >= level.elevationMm - 50 && high <= level.elevationMm + wall.height + 50 }).toEqual({ id: node.id, ok: true });
    }
  });
});
