/**
 * @jest-environment node
 *
 * #1315: a part's pipe connector states its design `flow` in the unit its service counts (a gas input in MBH, a
 * fixture's water supply or drainage fixture units, gallons per minute), as a pipe segment's stored flow is. It was
 * written as every pipe port's `VolumetricFlowRate` in gallons per minute, so a gas connector with flow 300 became a
 * 300 gpm port.
 *
 * It now follows the rule a pipe segment on the same system follows: a flow rate on the port only where the system
 * counts gallons per minute; fixture units in `MutinyBIM_FixtureUnits` and a gas load as a power in `MutinyBIM_Run`,
 * the sets a segment's load goes in, on the port; and no number, with a word in the report, where the unit isn't known.
 */
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, equipment, building, parts, runScript, sliceModel, units, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { danglingReferences, exportIfc, readStep, type ReadEntity } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs, text } from "./a13a-ifc-support";

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const GPM_M3_PER_S = 3.785411784e-3 / 60;
const BTU_PER_H_W = 0.29307107017222;
const { ft } = units;
const inch = units.in;

const script = defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true },
  run(ctx) {
    const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    const boiler = parts.part("Test boiler", { type: "300 MBH", category: "mechanical_equipment" });
    boiler.box({ length: inch(30), width: inch(24), height: inch(48) });
    boiler.connector("front", { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", shape: "round", diameter: inch(1), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 300, offset: [inch(-6), inch(0)] });
    boiler.connector("front", { id: "hws", label: "Heating water supply", domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: inch(1.5), flowDirection: "out", role: "source", endType: "plumbing_gas.threaded", flow: 40, offset: [inch(6), inch(0)] });
    boiler.connector("back", { id: "cd", label: "Condensate", domain: "pipe", systemKind: "condensate", shape: "round", diameter: inch(0.75), flowDirection: "out", role: "load", endType: "plumbing_gas.threaded", flow: 2 });
    const fixture = parts.part("Test fixture", { type: "one", category: "plumbing_fixture" });
    fixture.box({ length: inch(24), width: inch(20), height: inch(36) });
    fixture.connector("back", { id: "cw", label: "Cold water", domain: "pipe", systemKind: "domestic_cold_water", shape: "round", diameter: inch(0.5), flowDirection: "in", role: "load", endType: "plumbing_gas.threaded", flow: 4, offset: [inch(-4), inch(0)] });
    fixture.connector("bottom", { id: "w", label: "Waste", domain: "pipe", systemKind: "sanitary", shape: "round", diameter: inch(2), flowDirection: "out", role: "load", endType: "plumbing_gas.no_hub", flow: 3 });
    ctx.edit({ type: "save_part_types", label: "Test types", types: [{ typeId: "t.boiler", definition: boiler.build() }, { typeId: "t.fixture", definition: fixture.build() }] });
    equipment.place(ctx, { id: "b-1", level: L1, type: "t.boiler", at: { x: ft(5), y: ft(5) }, mark: "B-1" });
    equipment.place(ctx, { id: "f-1", level: L1, type: "t.fixture", at: { x: ft(5), y: ft(20) }, mark: "F-1" });
  },
});

async function build(def: ScriptDefinition): Promise<ModelState> {
  const m = new Log({ modelId: "connector-flow", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:part-connector-flow" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  for (const batch of out.batches) m.ok(batch);
  return m.head;
}

let warnings: readonly string[] = [];
/** Port name -> set name -> property or quantity name -> the number written. */
let byPort: Record<string, Record<string, Record<string, number>>> = {};

beforeAll(async () => {
  const model = await build(script);
  const out = exportIfc({ model, project: { id: "6f1d2c3b-4a59-4e8d-9c7b-2a1e0f3d4c5b", name: "Synthetic connector flow" }, timeStamp: "2026-12-15T00:00:00" });
  warnings = out.report.warnings;
  const file = readStep(out.text);
  expect(danglingReferences(file)).toEqual([]);
  const get = (n: number): ReadEntity => {
    const e = file.entities.get(n);
    if (!e) throw new Error(`no #${n}`);
    return e;
  };
  const defines = ofType(file, "IFCRELDEFINESBYPROPERTIES");
  byPort = {};
  for (const port of ofType(file, "IFCDISTRIBUTIONPORT")) {
    const sets: Record<string, Record<string, number>> = {};
    for (const set of defines.filter((r) => refs(r, 4).includes(port.id)).map((r) => get(ref(r, 5)))) {
      const props: Record<string, number> = {};
      for (const p of refs(set, set.type === "IFCPROPERTYSET" ? 4 : 5).map(get)) {
        // Single value: NominalValue (third). Bounded value: SetPointValue (sixth). Quantity: its value (fourth).
        const v = p.type === "IFCPROPERTYSINGLEVALUE" ? p.args[2] : p.type === "IFCPROPERTYBOUNDEDVALUE" ? p.args[5] : p.args[3];
        props[text(p, 0) ?? "?"] = v?.kind === "typed" && v.value.kind === "number" ? v.value.value : v?.kind === "number" ? v.value : NaN;
      }
      sets[text(set, 2) ?? "?"] = props;
    }
    byPort[text(port, 2) ?? "?"] = sets;
  }
});

describe("a part's pipe connector's flow is written in the unit its system counts (#1315)", () => {
  it("a gas connector's input is a gas load, as a power, and no flow rate", () => {
    const sets = byPort.Gas;
    expect(sets?.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
    expect(sets?.Pset_DistributionPortTypePipe?.NominalDiameter).toBeCloseTo(25.4, 6);
    expect(sets?.MutinyBIM_Run?.GasLoad).toBeCloseTo(300 * 1000 * BTU_PER_H_W, 6);
  });

  it("water supply and drainage connectors' fixture units are counted as fixture units, and no flow rate", () => {
    expect(byPort["Cold water"]?.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
    expect(byPort["Cold water"]?.MutinyBIM_FixtureUnits).toEqual({ SupplyFixtureUnits: 4 });
    expect(byPort.Waste?.Pset_DistributionPortTypePipe?.VolumetricFlowRate).toBeUndefined();
    expect(byPort.Waste?.MutinyBIM_FixtureUnits).toEqual({ DrainageFixtureUnits: 3 });
  });

  it("a connector on a system that counts gallons per minute keeps its flow rate", () => {
    expect(byPort["Heating water supply"]).toEqual({ Pset_DistributionPortTypePipe: { NominalDiameter: expect.closeTo(1.5 * 25.4, 6), VolumetricFlowRate: expect.closeTo(40 * GPM_M3_PER_S, 12) } });
  });

  it("a number whose system names no unit is left out, and the report says so", () => {
    expect(byPort.Condensate).toEqual({ Pset_DistributionPortTypePipe: { NominalDiameter: expect.closeTo(0.75 * 25.4, 6) } });
    expect(warnings).toContain("b-1: its connector cd carries 2, but its system (Condensate) doesn't say in what unit, so that number isn't in the file. To send it, give the connector a system whose kind counts its flow, then export again.");
  });
});
