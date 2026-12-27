/**
 * @jest-environment node
 *
 * A sheet that is open is drawn again only when something it is drawn from changes, and Print counts the unsaved edits
 * that reach it. Both ask `sheetDependsOn`. A plan draws more than what stands on its level: here each of those changes
 * redraws the sheet, and an edit it doesn't show does not.
 */
import * as kernel from "../src";
import { buildSheetSceneFor, sheetDependsOn, type BimElement, type ModelState } from "../src";
import { bindModelPacks, contribute, definePack, PACK_CONTRACT_VERSION, PackSet, unbindModelPacks } from "../src/packs";
import { ELEMENT_KIND_POINT } from "../src/registry/element-kind-point";
import { GLOBAL_PARTITION } from "../src/partition";
import { carryRevision } from "../src/revision-carry";
import { commit, FT, rect } from "./c7c-fixtures";

type Raw = { readonly type: string } & Record<string, unknown>;

const SHEET = "s-1";
const drain = (partId: string, levelId: string, x: number): Raw => ({ type: "place_part", partId, typeId: "test.drain", levelId, discipline: "plumbing", position: { x: x * FT, y: 8 * FT }, mark: partId.toUpperCase() });

/** Four storeys. The sheet has a plan of Level 1, with a tag and a dimension that name a drain on Level 4. */
function storeys(): ModelState {
  let m: ModelState = { modelId: "other-levels", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: kernel.DEFAULT_SETTINGS };
  const add = (c: Raw) => (m = commit(m, c));
  for (const n of [1, 2, 3, 4]) {
    add({ type: "create_level", levelId: `lvl-${n}`, name: `Level ${n}`, elevationMm: (n - 1) * 13 * FT });
    add({ type: "create_space", spaces: [{ spaceId: `hall-${n}`, number: `${n}00`, name: "Hall", levelId: `lvl-${n}`, outline: rect(0, 0, 40 * FT, 30 * FT) }] });
    add({ ...drain(`fd-${n}`, `lvl-${n}`, 10), ...(n === 1 ? { partType: kernel.exampleFloorDrain() } : {}) });
  }
  add({ type: "create_view", viewId: "v-1", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 96 }, crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 60 * FT, y: 40 * FT } } });
  add({ type: "create_sheet", sheetId: SHEET, number: "P-101", name: "Plan" });
  add({ type: "place_viewport", viewportId: "vp-1", sheetId: SHEET, viewId: "v-1", center: { x: 300, y: 300 } });
  add({ type: "add_drawing_item", itemId: "t-above", ownerId: "v-1", shape: "tag", points: [{ x: 50 * FT, y: 8 * FT }], tag: { elementId: "fd-4", template: "mark", leader: false } });
  add({ type: "add_drawing_item", itemId: "d-above", ownerId: "v-1", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 8 * FT }], dim: { kind: "aligned", refs: [null, { elementId: "hall-3", anchor: "center" }], offsetMm: 8 } });
  return m;
}

const model = storeys();
/** One record written over (or a new one), what is kept carried on as every edit carries it. */
function wrote(id: string, more: object): ModelState {
  const elements = { ...model.elements, [id]: { id, version: 1, authoredRev: {}, ...model.elements[id], ...more } as BimElement };
  carryRevision(model.elements, elements, [id]);
  return { ...model, elements };
}
const drawn = (m: ModelState) => buildSheetSceneFor(m, SHEET, { projectName: "Test" });
/** Drawn with nothing kept. */
const redrawn = (m: ModelState) => drawn({ ...m, elements: { ...m.elements } });
const above = { ...model.elements["fd-4"]?.partition };

it.each<[string, () => ModelState]>([
  ["a drain on the storey above, whose pipe hangs into this one", () => commit(model, drain("fd-9", "lvl-2", 20))],
  ["the mark of a drain far above that a tag here prints", () => wrote("fd-4", { mark: "FD-4B" })],
  ["the outline of a room far above that a dimension here follows", () => commit(model, { type: "edit_space", spaceId: "hall-3", outline: rect(0, 0, 20 * FT, 30 * FT) })],
  ["the name of a room on this level", () => commit(model, { type: "edit_space", spaceId: "hall-1", name: "Gallery" })],
  ["a grid stored on another level", () => wrote("g-9", { kind: "grid", label: "9", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 30 * FT }, partition: above })],
])("draws the sheet again for %s", (_name, edit) => {
  const before = drawn(model);
  const next = edit();
  const after = drawn(next);
  expect(after.primitives).toEqual(redrawn(next).primitives);
  expect(after.primitives).not.toEqual(before.primitives);
});

it("keeps the sheet for work its plan can't show", () => {
  const before = drawn(model);
  for (const next of [commit(model, drain("fd-9", "lvl-3", 20)), wrote("fd-3", { mark: "FD-3B" }), commit(model, { type: "edit_space", spaceId: "hall-4", name: "Gallery" })]) {
    expect(drawn(next).primitives).toBe(before.primitives);
    expect(redrawn(next).primitives).toEqual(before.primitives);
  }
});

it("counts an unsaved edit of any of them as one on the sheet", () => {
  const depends = sheetDependsOn(model, SHEET);
  const reaches = (id: string) => depends(id, model.elements[id]);
  expect(["fd-1", "fd-2", "fd-4", "hall-1", "hall-3"].filter((id) => !reaches(id))).toEqual([]);
  expect(["fd-3", "hall-4"].filter(reaches)).toEqual([]);
});

it("takes a record stored under no level as one any plan can show, unless it is only a record", () => {
  const m = commit(model, { type: "create_sheet", sheetId: "s-notes", number: "G-001", name: "Notes" });
  const [plan, notes] = [SHEET, "s-notes"].map((id) => sheetDependsOn(m, id));
  const stored = (kind: string) => ({ id: "x", version: 1, authoredRev: {}, kind, partition: GLOBAL_PARTITION }) as unknown as BimElement;
  const reached = ["zone", "a kind from an add-on", "determination", "question"].map((kind) => [plan, notes].map((depends) => depends?.("x", stored(kind))));
  expect(reached).toEqual([[true, false], [true, false], [false, false], [false, false]]);
});

it("counts a kind that runs through storeys when the model's add-on is the one that says so", () => {
  const LIFT = definePack({ id: "zzlift", name: "Lifts (test)", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(ELEMENT_KIND_POINT, [{ kind: "zzlift.shaft", label: "Lift", nature: "physical", spansLevels: true }])]);
  const lift = { id: "x", version: 1, authoredRev: {}, kind: "zzlift.shaft", partition: above } as unknown as BimElement;
  expect(sheetDependsOn(model, SHEET)("x", lift)).toBe(false);
  bindModelPacks(model.modelId, PackSet.create([LIFT]));
  try {
    expect(sheetDependsOn(model, SHEET)("x", lift)).toBe(true);
  } finally {
    unbindModelPacks(model.modelId);
  }
});
