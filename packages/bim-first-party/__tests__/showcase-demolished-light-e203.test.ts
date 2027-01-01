/** @jest-environment node */
import { buildSheetSceneFor, drawingCaps, sceneToSvg, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { evaluateEgressPhotometrics, evaluateNormalPhotometrics } from "@permitzip/bim-pack-electrical";
import { createShowcaseDemoModel } from "../src/seed";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-demolished-light");
}, 300_000);

const LIGHT = "a1103-old-light";
const print = (sheetId: string) => sceneToSvg(buildSheetSceneFor(model, sheetId, { projectName: "Showcase" })).replace(/\u00a0/g, " ");

describe("E-203 leaves out the emergency light A-1103 takes down", () => {
  it("counts neither its light nor its watts, and the building still passes", () => {
    expect(model.elements[LIGHT]).toMatchObject({ kind: "part", mark: "EM-RENO", phaseDemolished: "phase-new" });
    const egress = evaluateEgressPhotometrics(model);
    expect(egress).toMatchObject({ pass: true, demolishedFixtureIds: [LIGHT] });
    expect(egress.paths.flatMap((p) => p.evidence.candidateFixtureIds)).not.toContain(LIGHT);
    expect(evaluateNormalPhotometrics(model).demolishedFixtureIds).toEqual([LIGHT]);
  });

  it("prints the note under both schedules, with nothing out of place on either sheet", () => {
    expect(print("sheet-e203").split(drawingCaps("1 demolished light not counted.")).length - 1).toBe(2);
    expect(print("sheet-a1103-renovation-phases")).toContain("EM-RENO");
    for (const sheetId of ["sheet-e203", "sheet-a1103-renovation-phases"]) expect(sheetProof(model, sheetId, { labelsOnly: true }).findings).toEqual([]);
  });
});
