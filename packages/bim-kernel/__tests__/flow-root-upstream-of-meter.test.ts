/**
 * @jest-environment node
 *
 * #1316 B: a pressure run with no source connector, fed through an inline part
 * with directed ports (a meter: `in`, `out`). The stored flow was counted from
 * whichever run end's id sorted first, so with the main's capped end first the
 * walk ran backwards through the meter and the pieces between the meter and
 * the first tap stored 0. The count now starts at a run end upstream of the
 * meter, whatever the ids.
 */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState, type PartConnector, type PartTypeDefinition, type RunSegment } from "../src";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-17T00:00:00.000Z";
const PIPE = { shape: "pipe" as const, nominalMm: 1.25 * IN, material: "black_steel" as const };
const GAS = { id: "gas-1", kind: "natural_gas" as const, name: "Natural gas 1" };

function connector(id: string, x: number, flowDirection: PartConnector["flowDirection"], extra: Partial<PartConnector> = {}): PartConnector {
  return { id, label: id, domain: "pipe", systemKind: "natural_gas", position: [x, 0, 0], direction: [Math.sign(x) || 1, 0, 0], shape: "round", diameter: 1.25 * IN, flowDirection, ...extra } as PartConnector;
}

function type(familyName: string, category: PartTypeDefinition["category"], connectors: PartConnector[]): PartTypeDefinition {
  return {
    familyName,
    typeName: "test",
    category,
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    connectors,
    geometry: [{ kind: "box", center: [0, 0, 0], size: [200, 200, 200] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [200, 200] }],
    tagFields: [],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

/** Like the starter gas meter: an inline accessory, `in` then `out`, no declared roles. */
const METER = type("Gas meter", "pipe_accessory", [connector("in", -100, "in"), connector("out", 100, "out")]);
const RANGE = type("Gas range", "plumbing_fixture", [connector("g", 0, "in", { flow: 220, direction: [0, 1, 0] })]);
const FRYER = type("Gas fryer", "plumbing_fixture", [connector("g", 0, "in", { flow: 120, direction: [0, 1, 0] })]);

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  seq += 1;
  const d = withUpgradePolicy(
    () => true,
    () => planCommit(model, [], { idempotencyKey: `flow-root-${seq}-key`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command }, NOW),
  );
  if (!d.ok) throw new Error(`Expected ${command.type} to commit: ${d.error.message}`);
  return d.model;
}

function flow(model: ModelState, id: string): number | undefined {
  const el = model.elements[id];
  if (el?.kind !== "run_segment") throw new Error(`Expected run_segment ${id}, got ${el?.kind ?? "missing"}`);
  return (el as RunSegment).flow;
}

/**
 * A service stub (open end) into the meter's inlet; a main from its outlet,
 * east then north then east to an open end; a range and a fryer branched into
 * the main's last piece.
 */
function meteredMain(stub: string, main: string, meter: PartTypeDefinition = METER): ModelState {
  let m: ModelState = { modelId: `flow-root-${stub}-${main}`, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "place_part", partId: "gm-1", typeId: "pt-meter", partType: meter, levelId: "lvl-1", position: { x: 10 * FT, y: 20 * FT }, offsetMm: 8 * FT, mark: "GM-1" });
  m = commit(m, { type: "route_run", idPrefix: stub, levelId: "lvl-1", domain: "pipe", size: PIPE, system: GAS, elevationMm: 8 * FT, from: { kind: "part", partId: "gm-1", connectorId: "in" }, points: [{ x: 2 * FT, y: 20 * FT }] });
  m = commit(m, { type: "route_run", idPrefix: main, levelId: "lvl-1", domain: "pipe", size: PIPE, system: GAS, elevationMm: 8 * FT, from: { kind: "part", partId: "gm-1", connectorId: "out" }, points: [{ x: 20 * FT, y: 20 * FT }, { x: 20 * FT, y: 35 * FT }, { x: 40 * FT, y: 35 * FT }] });
  m = commit(m, { type: "place_part", partId: "gr-1", typeId: "pt-range", partType: RANGE, levelId: "lvl-1", position: { x: 26 * FT, y: 29 * FT }, offsetMm: 8 * FT, mark: "GR-1" });
  m = commit(m, { type: "place_part", partId: "gf-1", typeId: "pt-fryer", partType: FRYER, levelId: "lvl-1", position: { x: 34 * FT, y: 29 * FT }, offsetMm: 8 * FT, mark: "GF-1" });
  m = commit(m, { type: "route_run", idPrefix: "tap-r", levelId: "lvl-1", domain: "pipe", size: PIPE, system: GAS, elevationMm: 8 * FT, from: { kind: "part", partId: "gr-1", connectorId: "g" }, points: [{ x: 26 * FT, y: 35 * FT }], to: { kind: "run_branch", segmentId: `${main}-s3` } });
  // The range's tap cut the last piece of the main: the fryer taps the piece beyond it.
  const beyond = Object.values(m.elements).find((e) => e.kind === "run_segment" && e.id.startsWith(`${main}-`) && e.id !== `${main}-s1` && e.id !== `${main}-s2` && e.id !== `${main}-s3` && e.end.x > 30 * FT);
  m = commit(m, { type: "route_run", idPrefix: "tap-f", levelId: "lvl-1", domain: "pipe", size: PIPE, system: GAS, elevationMm: 8 * FT, from: { kind: "part", partId: "gf-1", connectorId: "g" }, points: [{ x: 34 * FT, y: 35 * FT }], to: { kind: "run_branch", segmentId: beyond?.id ?? `${main}-s3` } });
  return m;
}

describe("#1316 a pressure run fed through a meter counts from upstream of the meter", () => {
  it("stores the whole load on the main next to the meter when the main's far end sorts first", () => {
    // "main1-…" sorts before "svc1-…": before the fix the walk rooted at the main's far end.
    const m = meteredMain("svc1", "main1");
    expect([flow(m, "main1-s1"), flow(m, "main1-s2")]).toEqual([340, 340]);
    // The stub feeds the meter, so it carries the same load.
    expect(flow(m, "svc1-s1")).toBe(340);
    expect(flow(m, "tap-r-s1")).toBe(220);
    expect(flow(m, "tap-f-s1")).toBe(120);
  });

  it("gives the same stored flows whichever run end's id sorts first", () => {
    const a = meteredMain("svc1", "main1");
    const b = meteredMain("a-svc1", "main1");
    const flows = (m: ModelState, stub: string) => [flow(m, `${stub}-s1`), flow(m, "main1-s1"), flow(m, "main1-s2"), flow(m, "tap-r-s1"), flow(m, "tap-f-s1")];
    expect(flows(a, "svc1")).toEqual(flows(b, "a-svc1"));
  });

  it("leaves a run through an undirected inline part counted from its first run end, as before", () => {
    const bidirectional = type("Valve", "pipe_accessory", [connector("in", -100, "bidirectional"), connector("out", 100, "bidirectional")]);
    const m = meteredMain("svc1", "main1", bidirectional);
    // No directed part: the main's far end still sorts first, so the stub is a branch that carries nothing.
    expect(flow(m, "svc1-s1")).toBe(0);
    expect(flow(m, "main1-s1")).toBe(0);
  });
});
