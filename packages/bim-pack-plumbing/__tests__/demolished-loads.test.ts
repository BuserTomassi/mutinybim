/** @jest-environment node */
import { builtinPartType, loadPointsOfPart, type LoadPointElement } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { COPPER, CW, K15Model, PVC, SAN } from "../../bim-kernel/__tests__/k15-fixtures";
import { sampleMarket, sampleMarketLoadPointCommand } from "../../bim-kernel/__tests__/fixtures/sample-market";
import { GAS_LINE_SYSTEM, gasLineCommands } from "../../bim-kernel/__tests__/fixtures/gas-pe-line";
import { PipeHydraulicsEngine, PlumbingNetworkEngine, gasNetwork, pipeSystemReportOf, type PipeSystemSizing, type WaterReport } from "../src";

/** A fixture that is taken out puts nothing on the pipes that stay; an existing one that stays counts in full. Synthetic models only. */

type Pipe = Record<string, unknown>;
const phases = (m: K15Model, ids: readonly string[], set: Pipe) => m.ok({ type: "set_element_phases", ids, ...set } as never);
const demolish = (m: K15Model, ids: readonly string[]) => phases(m, ids, { phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
const units = (m: K15Model, systemId: string) => {
  const r = pipeSystemReportOf(m.head.elements, systemId);
  if (r?.kind !== "water" && r?.kind !== "drainage") throw new Error(`no report on ${systemId}: ${r?.kind}`);
  return r.totalFixtureUnits;
};
const LEFT_OUT = /demolished .* counted/;

/** 40 ft of 1 in. cold main to a 20 WSFU load, with a 20 ft branch to a 200 WSFU one at its middle. */
function coldMain(withBranch: boolean, values: Pipe = { wsfu_cold: 200 }): { m: K15Model; spur: string; old: string } {
  const m = new K15Model();
  const run = (idPrefix: string, points: unknown, extra: Pipe = {}) => m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: COPPER(1), system: CW, elevationMm: 0, points, ...extra } as never);
  run("main", [{ x: 0, y: 0 }, { x: 12_192, y: 0 }]);
  m.ok({ type: "create_load_point", points: [{ hostId: "main-s1", port: "end", values: { wsfu_cold: 20 }, mark: "KEEP" }] } as never);
  m.ok({ type: "set_system_design", systemId: "sys-cw", design: { pipe: { supplyPressurePsi: 60, minFixturePressurePsi: 25, demandCurve: "ashrae_a" } } } as never);
  if (!withBranch) return { m, spur: "", old: "" };
  run("spur", [{ x: 6096, y: 0 }, { x: 6096, y: 6096 }], { from: { kind: "run_branch", segmentId: "main-s1" } });
  const spur = Object.values(m.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("spur"))?.id ?? "";
  m.ok({ type: "create_load_point", points: [{ hostId: spur, port: "end", values, mark: "OLD" }] } as never);
  const old = Object.values(m.head.elements).find((e) => e.kind === "load_point" && e.mark === "OLD")?.id ?? "";
  return { m, spur, old };
}
function water(m: K15Model): WaterReport {
  const r = pipeSystemReportOf(m.head.elements, "sys-cw");
  if (r?.kind !== "water") throw new Error(`expected a water report, got ${r?.kind}`);
  return r;
}

describe("a cold main with a branch that is taken out", () => {
  test.each(["load point", "pipe"])("reads as if the branch were never there when its %s is demolished", (what) => {
    const kept = water(coldMain(false).m);
    const { m, spur, old } = coldMain(true);
    expect(water(m)).toMatchObject({ totalFixtureUnits: 220, pass: false });
    demolish(m, [what === "pipe" ? spur : old]);
    const r = water(m);
    expect(r).toMatchObject({ totalFixtureUnits: 20, peakGpm: kept.peakGpm, pass: true });
    expect(r.critical?.label).toBe(kept.critical?.label);
    expect(r.ends.map((e) => e.elementId)).not.toContain(old);
    expect(r.segments.find((s) => s.elementId === spur)).toMatchObject({ fixtureUnits: 0, gpm: 0 });
    expect(r.basis.filter((b) => LEFT_OUT.test(b))).toEqual(["1 demolished fixture or load point isn't counted"]);
  });

  test("a demolished load with no value is not reported as missing one", () => {
    const { m, old } = coldMain(true, { wsfu_hot: 1 });
    expect(water(m).unverified).toHaveLength(1);
    demolish(m, [old]);
    expect(water(m).unverified).toBeUndefined();
  });

  test("existing and temporary phases: one that stays counts, one that comes and goes does not", () => {
    const { m, old } = coldMain(true);
    phases(m, [old], { phaseCreated: "phase-existing" });
    expect(units(m, "sys-cw")).toBe(220);
    phases(m, [old], { phaseCreated: "phase-new", phaseDemolished: "phase-new" });
    expect(units(m, "sys-cw")).toBe(20);
  });
});

describe("a hand sink on cold, hot and waste", () => {
  const SYSTEMS = ["sys-cw", "sys-hw", "sys-san"] as const;
  const MARK = "K01-1";
  function market(sink: boolean): { m: K15Model; systems: readonly string[]; points: readonly string[] } {
    const m = new K15Model();
    const b = sampleMarket();
    for (const c of b.setup) if (!(c.type === "create_level" && m.head.elements[c.levelId ?? ""])) m.ok(c);
    m.ok(sampleMarketLoadPointCommand(sink ? b.points : b.points.filter((p) => p.mark !== MARK)));
    const points = Object.values(m.head.elements).filter((e): e is LoadPointElement => e.kind === "load_point" && e.mark === MARK);
    if (sink) {
      const type = builtinPartType("builtin:plumbing-hand-sink@1");
      if (!type) throw new Error("no hand sink");
      m.ok({ type: "place_part", partId: "sink", typeId: type.id, partType: type.definition, levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 0, mark: MARK } as never);
      for (const lp of points) m.ok({ type: "attach_part_to_load_point", loadPointId: lp.id, partId: "sink" });
    }
    const systems = SYSTEMS.filter((id) => m.head.elements[id]?.kind === "mep_system");
    return { m, systems, points: points.map((p) => p.id) };
  }

  test("demolishing the sink takes it off every pipe it was on, and off the cold side of the water heater", () => {
    const without = market(false);
    const { m, systems } = market(true);
    expect(systems).toEqual(SYSTEMS);
    expect(loadPointsOfPart(m.head.elements, "sink")).toHaveLength(3);
    const before = systems.map((id) => units(m, id));
    demolish(m, ["sink"]);
    const after = systems.map((id) => units(m, id));
    expect(after).toEqual(systems.map((id) => units(without.m, id)));
    for (const [i, v] of after.entries()) expect(v).toBeLessThan(before[i] ?? 0);
  });

  test("demolishing the water heater still counts the hot fixtures that stay", () => {
    const { m } = market(true);
    const before = units(m, "sys-cw");
    demolish(m, ["gwh"]);
    expect(units(m, "sys-cw")).toBe(before);
  });

  test("totals kept between edits follow a demolition and its undo", () => {
    const { m, systems } = market(true);
    const network = new PlumbingNetworkEngine();
    const reports = new PipeHydraulicsEngine();
    const read = () => systems.map((id) => [network.systemTotal(m.head, id)?.value, (reports.report(m.head, id) as WaterReport).totalFixtureUnits]);
    const fresh = () => systems.map((id) => [new PlumbingNetworkEngine().systemTotal(m.head, id)?.value, units(m, id)]);
    const start = read();
    const step = (set: Pipe) => {
      phases(m, ["sink"], set);
      network.advance(m.head, ["sink"]);
    };
    step({ phaseCreated: "phase-existing", phaseDemolished: "phase-new" });
    expect(read()).toEqual(fresh());
    expect(read()).not.toEqual(start);
    step({ phaseDemolished: null });
    expect(read()).toEqual(start);
  });
});

describe("drains and sizing", () => {
  /** 20 ft of 4 in. drain at 1/4 in. per ft: a 2 DFU basin at its head, a closet on a branch. */
  function drain(): { m: K15Model; closet: string } {
    const m = new K15Model();
    m.ok({ type: "save_connection_type", entry: { designator: "WC", trade: "plumbing", description: "Water closet", quantities: { dfu: 4 } } } as never);
    m.ok({ type: "route_run", domain: "pipe", idPrefix: "d", levelId: "lvl-1", size: PVC(4), system: SAN, elevationMm: 0, points: [{ x: 0, y: 0 }, { x: 6096, y: 0 }], slopeInPerFt: 0.25 } as never);
    m.ok({ type: "route_run", domain: "pipe", idPrefix: "arm", levelId: "lvl-1", size: PVC(4), system: SAN, elevationMm: 0, points: [{ x: 3048, y: 0 }, { x: 3048, y: 3048 }], slopeInPerFt: 0.25, from: { kind: "run_branch", segmentId: "d-s1" } } as never);
    const arm = Object.values(m.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("arm"))?.id ?? "";
    m.ok({ type: "create_load_point", points: [{ hostId: "d-s1", port: "start", values: { dfu: 2 }, mark: "LAV" }, { hostId: arm, port: "end", connectionType: "WC", mark: "WC-1" }] } as never);
    return { m, closet: Object.values(m.head.elements).find((e) => e.kind === "load_point" && e.mark === "WC-1")?.id ?? "" };
  }
  const sizeOf = (m: K15Model) => {
    const r = builtinCalcRegistry().run({ calc: "plumbing.size_system", inputs: { system_id: "sys-san" }, model: m.head, state: "VA" });
    if (!r.ok) throw new Error(r.reason);
    return (r.run.detail as PipeSystemSizing).proposals.find((p) => p.segmentId === "d-s1");
  };

  test("a demolished water closet neither loads the drain nor holds it to 3 in.", () => {
    const { m, closet } = drain();
    expect(units(m, "sys-san")).toBe(6);
    const before = sizeOf(m);
    demolish(m, [closet]);
    expect(units(m, "sys-san")).toBe(2);
    const after = sizeOf(m);
    expect(before).toMatchObject({ belowWaterCloset: true });
    expect(before?.proposedIn).toBeGreaterThanOrEqual(3);
    expect(after?.belowWaterCloset).not.toBe(true);
    expect(after?.proposedIn).toBeLessThan(3);
  });
});

describe("gas", () => {
  test.each([["an appliance", "doas", "doas"], ["a load point", { loadPointMbh: 100 }, "K10"]] as const)("%s that is taken out is off the network and the report", (_, end, mark) => {
    const m = new K15Model();
    for (const c of gasLineCommands({ fuel: "natural", end })) if (c.type !== "create_level") m.ok(c);
    const mbh = () => {
      const r = pipeSystemReportOf(m.head.elements, GAS_LINE_SYSTEM);
      return [gasNetwork(m.head, GAS_LINE_SYSTEM)?.totalMbh, r?.kind === "gas" ? r.totalMbh : null].map((v) => Math.round(v ?? Number.NaN));
    };
    expect(mbh()).toEqual(end === "doas" ? [224, 224] : [100, 100]);
    demolish(m, Object.values(m.head.elements).filter((e) => e.id === mark || (e.kind === "load_point" && e.mark === mark)).map((e) => e.id));
    expect(mbh()).toEqual([0, 0]);
    expect(gasNetwork(m.head, GAS_LINE_SYSTEM)?.appliances).toEqual([]);
  });
});
