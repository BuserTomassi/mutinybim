/**
 * @jest-environment node
 *
 * #1329: on a gravity drain a branch's `fittings.pipe_tee` was accepted and
 * dropped; the kernel placed its own drainage fitting and said nothing. The
 * pick now names the branch family for the drain branch slots it is made for
 * (`drain_branch_hv`, `drain_branch_hh`), as `pipe_elbow_90` does for turns.
 * A pick that can't take the branch is refused with the family's reason, and
 * a 45° branch still matches a 45° wye when the pick isn't made at 45°.
 */
import { DEFAULT_SETTINGS, planCommit, type Command, type ModelState, type RunFitting } from "../src";
import "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const IN = 25.4;
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const PVC3 = { shape: "pipe" as const, nominalMm: 3 * IN, material: "pvc" as const };
const PVC2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };
let n = 0;

function plan(model: ModelState, command: Command) {
  return planCommit(model, [], { idempotencyKey: `dbt-1329-${++n}`, baseRevision: model.revision, actor: { id: "priya", name: "Priya", kind: "human" }, command }, () => "2026-12-17T00:00:00.000Z");
}
function commit(model: ModelState, command: Command): ModelState {
  const d = plan(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

/** A 3" PVC sanitary trunk sloped toward its start (x = 0). */
function trunk(): ModelState {
  let m: ModelState = { modelId: "dbt-1329", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "pipe", size: PVC3, system: SAN, elevationMm: -2 * FT, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }] } as Command);
  return commit(m, { type: "set_slope", segmentId: "trunk-s1", inPerFt: 0.25, flow: "toward_start" } as Command);
}

/** A 2" branch off the trunk at 10 ft: square, or aimed upstream at 45°. */
function branch(fittings?: Record<string, { family: string }>, upstream45 = false): Command {
  const at = { x: 10 * FT, y: 0 };
  const out = upstream45 ? { x: 10 * FT + 4 * FT, y: 4 * FT } : { x: 10 * FT, y: 4 * FT };
  return { type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC2, system: SAN, from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [at, out], ...(fittings ? { fittings } : {}) } as Command;
}

const branchFamily = (m: ModelState): string | undefined =>
  Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.id.startsWith("br") && (e.fittingType === "tee" || e.fittingType === "wye"))?.family;

describe("#1329 a drain branch uses or refuses fittings.pipe_tee", () => {
  const m = trunk();

  it("by default a square level branch is a combination wye & 1/8 bend", () => {
    expect(branchFamily(commit(m, branch()))).toBe("dwv.combo_wye_eighth");
  });

  it("a pipe_tee pick is placed on the branch", () => {
    expect(branchFamily(commit(m, branch({ pipe_tee: { family: "pipe.wye" } })))).toBe("pipe.wye");
  });

  it("a pipe_tee pick that can't take drainage is refused with its reason, never dropped", () => {
    const d = plan(m, branch({ pipe_tee: { family: "dwv.vent_tee" } }));
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.error.message).toMatch(/no sweep, so it can't take drainage/);
  });

  it("a family made for only one direction change fills only that slot: a sanitary tee leaves a level branch to the default", () => {
    expect(branchFamily(commit(m, branch({ pipe_tee: { family: "dwv.sanitary_tee" } })))).toBe("dwv.combo_wye_eighth");
  });

  it("a slot named on its own wins over pipe_tee", () => {
    expect(branchFamily(commit(m, branch({ pipe_tee: { family: "pipe.wye" }, drain_branch_hh: { family: "dwv.combo_wye_eighth" } })))).toBe("dwv.combo_wye_eighth");
  });

  it("a 45° branch aimed upstream still matches the 45° wye when the pipe_tee pick is a square branch", () => {
    expect(branchFamily(commit(m, branch(undefined, true)))).toBe("dwv.wye");
    expect(branchFamily(commit(m, branch({ pipe_tee: { family: "dwv.combo_wye_eighth" } }, true)))).toBe("dwv.wye");
  });
});
