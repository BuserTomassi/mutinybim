/**
 * @jest-environment node
 *
 * A light demolished on a renovation is gone once the work is done, so no
 * lighting check counts its light or its watts. An existing light that stays
 * still counts. Before, a corridor kept its emergency lighting PASS with both
 * of its emergency lights demolished.
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, builtinFormTemplate, builtinPartType, executeCommand, withUpgradePolicy, type Command, type FormScheduleDefinition, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { LintEngine, readLintConfig } from "@permitzip/bim-lint";
import {
  PHOTOMETRIC_FORM_ROWS,
  RADIANCE_EXPORT_TARGET,
  evaluateEgressPhotometrics,
  evaluateExteriorSitePhotometrics,
  evaluateNormalPhotometrics,
  exportRadianceScene,
} from "@permitzip/bim-pack-electrical";

installFirstPartyAddOns();

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: x * FT, y: y * FT });

function run(initial: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type} failed: ${r.error.message}`);
    return r.model;
  }, initial));
}

/** A 30 by 6 ft corridor lit by the given lights, each a 2x4 troffer with a rated 90-minute battery. */
function corridor(lights: Readonly<Record<string, number>>, familyName?: string): ModelState {
  const troffer = builtinPartType("builtin:troffer-2x4-led-em@1")!;
  const corners = [pt(0, 0), pt(30, 0), pt(30, 6), pt(0, 6)];
  const ids = Object.keys(lights);
  return run({ modelId: "demolished-lights", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: troffer.id, definition: { ...troffer.definition, ...(familyName ? { familyName } : {}) } }] },
    {
      type: "add_architecture", levelId: "L1", openings: [], casework: [],
      walls: corners.map((start, i) => ({ wallId: `w${i}`, start, end: corners[(i + 1) % 4]!, thicknessMm: 150, heightMm: 3000 })),
      rooms: [{ roomId: "corr", number: "100", name: "Main Egress Corridor", outline: corners }],
    },
    ...ids.map((partId): Command => ({ type: "place_part", partId, typeId: troffer.id, levelId: "L1", position: pt(lights[partId]!, 3), offsetMm: 9 * FT, mark: partId.toUpperCase() })),
    {
      type: "set_element_values", elementIds: ids,
      values: {
        "electrical.photometric_profile": "troffer_2x4_led", "electrical.emergency_mode": "battery_pack", "electrical.emergency_lumens": 1400,
        "electrical.emergency_runtime_min": 90, "electrical.emergency_end_factor": 0.6, "electrical.egress_fixture": true,
      },
    },
    { type: "set_element_phases", ids, phaseCreated: "phase-existing" },
  ]);
}

const demolish = (m: ModelState, ...ids: string[]) => run(m, [{ type: "demolish_elements", ids, phaseId: "phase-new" }]);

const BOTH = { "em-1": 7, "em-2": 23 };
const both = corridor(BOTH);
const oneGone = demolish(both, "em-2");
const allGone = demolish(both, "em-1", "em-2");
/** The same corridor with only the light that stays ever drawn: what each check should read once EM-2 is out. */
const onlyOne = corridor({ "em-1": 7 });

function messages(calc: string, model: ModelState, inputs: Record<string, unknown> = {}): string[] {
  const result = builtinCalcRegistry().run({ calc, model, inputs });
  if (!result.ok) throw new Error(result.reason);
  return result.run.issues.map((i) => i.message);
}

describe("demolished lights", () => {
  it("existing lights that stay count, and the corridor passes", () => {
    const egress = evaluateEgressPhotometrics(both);
    expect(egress).toMatchObject({ pass: true, emergencyFixtureCount: 2 });
    expect(egress.demolishedFixtureIds).toBeUndefined();
    const normal = evaluateNormalPhotometrics(both);
    expect(normal).toMatchObject({ pass: true, totalFixtures: 2, totalWatts: 64 });
    expect(normal.demolishedFixtureIds).toBeUndefined();
  });

  it("emergency lighting reads as if the demolished light were not there, and names it", () => {
    const egress = evaluateEgressPhotometrics(oneGone);
    const expected = evaluateEgressPhotometrics(onlyOne);
    expect(expected.coverage.status).toBe("fail");
    expect(egress.paths).toEqual(expected.paths);
    expect(egress).toMatchObject({ pass: false, emergencyFixtureCount: 1, demolishedFixtureIds: ["em-2"] });
    expect(messages("electrical.photometrics_egress", oneGone))
      .toContain("1 demolished emergency light left out: em-2.");
  });

  it("a corridor whose emergency lights are all demolished no longer passes", () => {
    const egress = evaluateEgressPhotometrics(allGone);
    expect(egress).toMatchObject({ pass: false, passingPaths: 0, emergencyFixtureCount: 0, demolishedFixtureIds: ["em-1", "em-2"] });
    expect(egress.paths[0]?.evidence).toMatchObject({ status: "not_checked", reason: "no_eligible_fixture" });
    const said = messages("electrical.photometrics_egress", allGone);
    expect(said).toContain("Every emergency light here is demolished. Add emergency lights, or keep enough of the existing ones.");
    expect(said).toContain("2 demolished emergency lights left out: em-1, em-2.");
  });

  it("normal light, watts and watts per square foot drop the demolished light", () => {
    const normal = evaluateNormalPhotometrics(oneGone);
    expect(normal.spaces).toEqual(evaluateNormalPhotometrics(onlyOne).spaces);
    // One 32 W troffer over 180 sq ft.
    expect(normal).toMatchObject({ pass: false, totalFixtures: 1, totalWatts: 32, overallLpdWPerSqFt: 0.178, demolishedFixtureIds: ["em-2"] });
    expect(messages("electrical.photometrics_normal", oneGone)).toContain("1 demolished light left out: em-2.");
  });

  it("names a demolished light only for the level asked about", () => {
    const m = run(oneGone, [{ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 }]);
    expect(evaluateNormalPhotometrics(m, { level: "L2" }).demolishedFixtureIds).toBeUndefined();
    expect(evaluateEgressPhotometrics(m, { level: "L2" }).demolishedFixtureIds).toBeUndefined();
    expect(evaluateEgressPhotometrics(m, { level: "L1" }).demolishedFixtureIds).toEqual(["em-2"]);
  });

  it("a phase added to the project counts as demolition too, and undoing it counts the light again", () => {
    const later = run(both, [
      { type: "create_phase", phaseId: "phase-2", name: "Phase 2", after: "phase-new" },
      { type: "demolish_elements", ids: ["em-2"], phaseId: "phase-2" },
    ]);
    expect(evaluateEgressPhotometrics(later).demolishedFixtureIds).toEqual(["em-2"]);
    const back = run(later, [{ type: "undemolish_elements", ids: ["em-2"] }]);
    expect(evaluateEgressPhotometrics(back)).toMatchObject({ pass: true, emergencyFixtureCount: 2 });
  });

  it("the model checks report the corridor once its lights are demolished", () => {
    const rules = (m: ModelState) => {
      const lint = new LintEngine();
      lint.build(m);
      return lint.check({ config: readLintConfig({ ruleset: "default", include_linked: false }) }).map((f) => f.rule).filter((r) => r.startsWith("photometrics-"));
    };
    expect(rules(both)).toEqual([]);
    expect(rules(oneGone).sort()).toEqual(["photometrics-egress-compliance", "photometrics-normal-illuminance"]);
    expect(rules(allGone).sort()).toEqual(["photometrics-egress-compliance", "photometrics-normal-illuminance"]);
  });

  it("the printed schedules say how many were not counted, only when there are any", () => {
    const notes = (m: ModelState, kind: string) => {
      const row = PHOTOMETRIC_FORM_ROWS.find((r) => r.kind === kind)!;
      return row.evaluate(m, { kind, template: builtinFormTemplate(kind) } as FormScheduleDefinition).notes;
    };
    for (const kind of ["photometric_summary", "egress_lighting_compliance"]) {
      expect(notes(both, kind)).toHaveLength(2);
      expect(notes(oneGone, kind).slice(2)).toEqual(["[3] 1 demolished light not counted."]);
      expect(notes(allGone, kind).slice(2)).toEqual(["[3] 2 demolished lights not counted."]);
    }
  });

  it("site lighting leaves a demolished pole out of its light, watts and schedule", () => {
    const poles = corridor(BOTH, "Site light pole");
    const onePole = demolish(poles, "em-2");
    const zones = [{ id: "lot", name: "Lot", outline: [pt(0, 0), pt(30, 0), pt(30, 6), pt(0, 6)] }];
    const site = (m: ModelState) => evaluateExteriorSitePhotometrics(m, { gridSpacingFt: 2, zones, zonesOnly: true });
    const before = site(poles);
    const after = site(onePole);
    expect(before).toMatchObject({ totalExteriorLuminaires: 2, totalExteriorWatts: 64 });
    expect(before.demolishedFixtureIds).toBeUndefined();
    expect(after).toMatchObject({ totalExteriorLuminaires: 1, totalExteriorWatts: 32, demolishedFixtureIds: ["em-2"] });
    expect(after.overallAvgFc).toBeLessThan(before.overallAvgFc);
    expect(after.luminaires.flatMap((l) => l.elementIds)).toEqual(["em-1"]);
    expect(messages("electrical.photometrics_site", onePole, { zones, zonesOnly: true })).toContain("1 demolished exterior light left out: em-2.");
  });

  it("the Radiance scene leaves a demolished light out and counts it", () => {
    const scene = exportRadianceScene(oneGone);
    expect(scene.luminairesRad).toContain("lum_em-1");
    expect(scene.luminairesRad).not.toContain("lum_em-2");
    expect(scene.summary).toMatchObject({ luminaireCount: 1, demolishedLuminaireCount: 1 });
    const file = (model: ModelState) => RADIANCE_EXPORT_TARGET.write({ model, project: { name: "Sample" } } as Parameters<typeof RADIANCE_EXPORT_TARGET.write>[0]).summary;
    expect(file(oneGone)).toContain("1 luminaire(s), 1 demolished left out,");
    expect(file(both)).not.toContain("demolished");
  });
});
