/**
 * @jest-environment node
 *
 * The asset register lists every placed asset, and its procurement columns
 * only what the job has to order. Three equal air handlers with a 30 week
 * lead time: the job builds one for Fit-out (2027-09-06), one stays from
 * before the job and one is demolished, both in Early work (2027-01-04).
 */
import {
  ASSET_EXISTING_TEXT,
  DEFAULT_SETTINGS,
  assetHandoverWorkbook,
  assetRegister,
  assetRegisterScheduleDefinition,
  executeCommand,
  withLeadTime,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import { openScheduleWithFallback } from "../src/schedules/engine";

const AIR_HANDLER = {
  familyName: "Air handler", typeName: "10 ton", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }], symbol: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
} as unknown as PartTypeDefinition;
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const part = (id: string, x: number, stage: string, typeId = "t") =>
  el({ id, kind: "part", typeId, levelId: "L1", position: { x, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: id, values: {}, constructionStageId: stage });
const stage = (id: string, name: string, order: number, plannedStart: string) => el({ id, kind: "construction_stage", stage: { name, order, plannedStart } });

function apply(model: ModelState, command: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command as unknown as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

function allNew(): ModelState {
  const els = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t", kind: "part_type", definition: withLeadTime(AIR_HANDLER, { weeks: 30, source: "Quote Q-1" }) }),
    stage("early", "Early work", 1, "2027-01-04"),
    stage("fit", "Fit-out", 2, "2027-09-06"),
    part("new", 0, "fit"), part("stays", 5_000, "early"), part("goes", 10_000, "early"),
  ];
  return { modelId: "renovation", revision: 0 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
}

function renovation(): ModelState {
  const existing = apply(allNew(), { type: "set_element_phases", ids: ["stays", "goes"], phaseCreated: "phase-existing" });
  return apply(existing, { type: "set_element_phases", ids: ["goes"], phaseDemolished: "phase-new" });
}

const procurement = { longLeadOverWeeks: 12, statusDate: "2026-12-31" };
const register = (m: ModelState) => assetRegister(m.elements, { includeProcurement: procurement });
const open = (m: ModelState) => openScheduleWithFallback(m, assetRegisterScheduleDefinition({ includeProcurement: { longLeadOverWeeks: 12 } }), { viewId: "v", revision: m.revision });
const COLUMNS = ["selection_state", "lead_weeks", "long_lead", "need_stage", "need_by", "order_by"];
const cells = (session: ReturnType<typeof open>, id: string) => {
  const grid = session.rows();
  return COLUMNS.map((c) => {
    const col = grid.values.get(c);
    const v = col && "values" in col ? [...(col.values as Iterable<unknown>)][grid.elementIds.indexOf(id)] : undefined;
    return v === undefined || v === null || Number.isNaN(v) ? "" : v;
  });
};

describe("asset register procurement and what was there before the job", () => {
  it("lists every asset, and gives order dates only to the one the job builds", () => {
    const reg = register(renovation());
    expect(reg.rows.map((r) => r.assetId)).toEqual(["goes", "new", "stays"]);
    expect(reg.rows.filter((r) => "procurement" in r).map((r) => r.assetId)).toEqual(["new"]);
    // Fit-out on 2027-09-06 less 30 weeks. The existing units' stage is eight months earlier.
    expect(reg.rows.find((r) => r.assetId === "new")?.procurement).toMatchObject({
      leadTimeWeeks: 30, longLead: true, earliestNeedStage: "Fit-out", needDate: "2027-09-06", orderByDate: "2027-02-08", floatDays: 39, urgency: "ok",
    });
    expect(reg.procurement).toMatchObject({ existingCount: 2, longLeadCount: 1, bySelectionState: { selected: 0, allowance: 0, generic: 1 }, byUrgency: { late: 0, ok: 1 } });
  });

  it("changes nothing for a job with no existing work", () => {
    const reg = register(allNew());
    expect(reg.rows.map((r) => r.procurement?.orderByDate)).toEqual(["2026-06-08", "2026-06-08", "2026-06-08"]);
    expect(reg.procurement).not.toHaveProperty("existingCount");
    expect(reg.procurement?.byUrgency.late).toBe(3);
  });

  it("keeps the rest of an existing asset's row", () => {
    const plain = assetRegister(renovation().elements);
    const stays = (r: ReturnType<typeof assetRegister>) => r.rows.find((x) => x.assetId === "stays");
    expect(stays(register(renovation()))).toEqual(stays(plain));
    expect(register(renovation()).missing).toEqual(plain.missing);
  });

  it("reports no lead time problem for a type the job builds nothing of", () => {
    const m = renovation();
    const noSource = { ...AIR_HANDLER, familyName: "Boiler", typeValues: { lead_time_weeks: 14 } };
    const withBoiler = { ...m, elements: { ...m.elements, b: el({ id: "b", kind: "part_type", definition: noSource }), "boiler-1": part("boiler-1", 20_000, "fit", "b") } };
    expect(register(withBoiler).problems.map((p) => p.elementId)).toEqual(["b"]);
    expect(register(apply(withBoiler, { type: "set_element_phases", ids: ["boiler-1"], phaseCreated: "phase-existing" })).problems).toEqual([]);
  });

  it("leaves existing assets off the handover workbook's Procurement sheet, and says so", () => {
    const sheets = assetHandoverWorkbook(register(renovation()));
    const sheet = (name: string) => sheets.sheets.find((s) => s.name === name);
    expect(sheet("Procurement")?.rows.map((r) => r[0])).toEqual(["new"]);
    expect(sheet("Component")?.rows).toHaveLength(3);
    const contents = (m: ModelState) => String(assetHandoverWorkbook(register(m)).sheets.find((s) => s.name === "Contents")?.rows.find((r) => r[0] === "Procurement")?.[2]);
    expect(contents(renovation())).toContain("2 existing assets aren't listed: nothing to order.");
    expect(contents(allNew())).not.toContain("existing");
  });

  it("prints EXISTING and no dates in the live schedule, and follows a unit that becomes new", () => {
    const m = renovation();
    const session = open(m);
    expect(session.rows().elementIds).toEqual(["goes", "new", "stays"]);
    expect(cells(session, "new")).toEqual(["generic", 30, "LONG LEAD", "Fit-out", "2027-09-06", "2027-02-08"]);
    expect(cells(session, "stays")).toEqual([ASSET_EXISTING_TEXT, "", "", "", "", ""]);
    expect(cells(session, "goes")).toEqual([ASSET_EXISTING_TEXT, "", "", "", "", ""]);
    const after = apply(m, { type: "set_element_phases", ids: ["stays"], phaseCreated: "phase-new" });
    session.apply({ model: after, revision: 1, changedIds: ["stays"] });
    expect(cells(session, "stays")).toEqual(["generic", 30, "LONG LEAD", "Early work", "2027-01-04", "2026-06-08"]);
  });
});
