/** @jest-environment node */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { K15Model, PVC, SAN } from "../../bim-kernel/__tests__/k15-fixtures";
import { interpolateTable, pipeSystemReportOf, type DrainageReport } from "../src";

/** Past the last row of a DFU-to-gpm table the flow is held, so it is only the least the drain carries: never enough for a pass. Synthetic runs only. */

type Pipe = Record<string, unknown>;
type Point = { x: number; y: number };
const PAST = /past the last row/;
const TABLE = [{ dfu: 100, gpm: 45 }, { dfu: 10, gpm: 27 }];

function run(m: K15Model, idPrefix: string, inches: number, points: readonly Point[], extra: Pipe = {}): void {
  m.ok({ type: "route_run", domain: "pipe", idPrefix, levelId: "lvl-1", size: PVC(inches), system: SAN, elevationMm: 0, points, slopeInPerFt: 0.25, ...extra } as never);
}
function load(m: K15Model, hostId: string, dfu: number, mark: string): void {
  m.ok({ type: "create_load_point", points: [{ hostId, port: "start", values: { dfu }, mark }] } as never);
}
/** 20 ft of drain at 1/4 in. per ft carrying one lumped load. A 4 in. one carries 82 gpm half full, a 2 in. one 13 gpm. */
function drain(dfu: number, pipe: Pipe, inches = 4): K15Model {
  const m = new K15Model();
  run(m, "d", inches, [{ x: 0, y: 0 }, { x: 6096, y: 0 }]);
  load(m, "d-s1", dfu, "LOAD");
  m.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe } } as never);
  return m;
}
function report(m: K15Model): DrainageReport {
  const r = pipeSystemReportOf(m.head.elements, "sys-san");
  if (r?.kind !== "drainage") throw new Error(`expected a drainage report, got ${r?.kind}`);
  return r;
}
const warned = (r: DrainageReport) => r.warnings.filter((w) => PAST.test(w.message)).map((w) => w.message);

describe("a load past the last row of the drain flow table", () => {
  test("passes up to the largest row, in whatever order it was typed, and has no verdict beyond it", () => {
    const at = report(drain(100, { drainFlowTable: TABLE }));
    expect([at.pass, at.segments[0]?.ok, at.unverified]).toEqual([true, true, undefined]);
    expect(warned(at)).toEqual([]);
    for (const dfu of [101, 1000, 5000]) {
      const beyond = report(drain(dfu, { drainFlowTable: TABLE }));
      expect(beyond.segments[0]).toMatchObject({ fixtureUnits: dfu, designGpm: 45, ok: null });
      expect(beyond.pass).toBeNull();
      expect(warned(beyond)).toEqual([expect.stringContaining(`carries ${dfu} DFU, past the last row (100 DFU)`)]);
      expect(beyond.unverified).toEqual(warned(beyond));
    }
  });

  test("the calculation reports no verdict and says what to do", () => {
    const m = drain(1000, { drainFlowTable: TABLE });
    const r = builtinCalcRegistry().run({ calc: "plumbing.pipe_system", inputs: { system_id: "sys-san" }, model: m.head, state: "VA" });
    if (!r.ok) throw new Error(r.reason);
    expect(r.run.values.find((v) => v.key === "pass")?.value).toBeNull();
    expect(r.run.issues.map((i) => i.message).join(" ")).toMatch(/held at 45 gpm there, so the real flow can be higher.*Use a table that covers the load/);
  });

  test("a pipe that fails on the held flow still fails, and the system still warns", () => {
    const r = report(drain(1000, { drainFlowTable: TABLE }, 2));
    expect([r.pass, r.segments[0]?.ok]).toEqual([false, false]);
    expect(warned(r)).toHaveLength(1);
    expect(r.warnings.some((w) => /go up a size/.test(w.message))).toBe(true);
  });

  test("a pipe over its DFU limit still fails; one inside it still has no known flow", () => {
    const limit = (maxDfu: number) => report(drain(1000, { drainFlowTable: TABLE, capacityTable: [{ nominalIn: 4, inPerFt: 0.25, maxDfu }] }));
    expect(limit(180).pass).toBe(false);
    expect(limit(2000).pass).toBeNull();
  });

  test("only the pipes past the row lose their pass", () => {
    const m = new K15Model();
    run(m, "main", 4, [{ x: 0, y: 0 }, { x: 12_192, y: 0 }]);
    load(m, "main-s1", 60, "HEAD");
    run(m, "arm", 4, [{ x: 6096, y: 0 }, { x: 6096, y: 3048 }], { from: { kind: "run_branch", segmentId: "main-s1" } });
    const arm = Object.values(m.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("arm"));
    m.ok({ type: "create_load_point", points: [{ hostId: arm?.id, port: "end", values: { dfu: 70 }, mark: "ARM" }] } as never);
    m.ok({ type: "set_system_design", systemId: "sys-san", design: { pipe: { drainFlowTable: TABLE } } } as never);
    const r = report(m);
    const byLoad = r.segments.map((s) => [s.fixtureUnits, s.ok]).sort((a, b) => Number(a[0]) - Number(b[0]));
    expect(byLoad).toEqual([[70, true], [130, null]]);
    expect(r.pass).toBeNull();
    expect(warned(r)).toHaveLength(1);
  });

  test("a held flow is not read as too slow to scour", () => {
    const slow = [{ dfu: 1, gpm: 1 }];
    expect(report(drain(1, { drainFlowTable: slow })).warnings.some((w) => /scour/.test(w.message))).toBe(true);
    expect(report(drain(2, { drainFlowTable: slow })).warnings.some((w) => /scour/.test(w.message))).toBe(false);
  });
});

test("a pipe that drains nothing is not read at the table's first row", () => {
  // 13 gpm of 2 in. drain against a first row of 27 gpm.
  const r = report(drain(0, { drainFlowTable: TABLE }, 2));
  expect(r.segments[0]).toMatchObject({ fixtureUnits: 0, designGpm: 0, ok: true });
  expect(r.pass).toBe(true);
  // Anything at all still reads the first row.
  expect(report(drain(1, { drainFlowTable: TABLE }, 2)).segments[0]).toMatchObject({ designGpm: 27, ok: false });
});

describe("controls", () => {
  test("the built-in fit has no end", () => {
    const r = report(drain(1000, {}));
    expect(r.segments[0]?.designGpm).toBeCloseTo(1.47 * 1000 ** 0.735, 2);
    expect([r.pass, r.unverified]).toEqual([false, undefined]);
    expect(warned(r)).toEqual([]);
  });

  test("storm loads are gpm and never read the table", () => {
    const m = new K15Model();
    const storm = { id: "sys-st", kind: "storm", name: "Storm" };
    run(m, "s", 6, [{ x: 0, y: 0 }, { x: 6096, y: 0 }], { system: storm });
    m.ok({ type: "create_load_point", points: [{ hostId: "s-s1", port: "start", values: { gpm_fixed: 120 }, mark: "RD" }] } as never);
    m.ok({ type: "set_system_design", systemId: "sys-st", design: { pipe: { drainFlowTable: TABLE } } } as never);
    const r = pipeSystemReportOf(m.head.elements, "sys-st");
    if (r?.kind !== "drainage") throw new Error("expected a drainage report");
    expect(r.segments[0]?.designGpm).toBe(120);
    expect([r.pass, warned(r)]).toEqual([true, []]);
  });

  test("the table itself is still read as flat past its end", () => {
    expect(interpolateTable(TABLE.map((p) => ({ x: p.dfu, y: p.gpm })), 5000)).toBe(45);
  });
});
