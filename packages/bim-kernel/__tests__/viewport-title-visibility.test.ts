/**
 * @jest-environment node
 *
 * A viewport prints its view name and scale under the frame. Both stay shown
 * when the fields are absent. `set_viewport_title` hides either one, and only
 * a peer that reads `documents:viewport_title_visibility` stores that choice.
 * One view still sits on at most one sheet.
 */
import { CLIENT_FEATURES, PROTOCOL_FEATURES, SERVER_FEATURES, clientProtocol, serverProtocol } from "@permitzip/bim-sync";
import {
  DEFAULT_SETTINGS,
  VIEWPORT_TITLE_VISIBILITY_FEATURE,
  buildSheetSceneFor,
  executeCommand,
  toDocumentRecord,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Primitive,
  type Revision,
} from "../src";

const TITLE = "1  LEVEL 1 PLAN";
const SCALE = 'SCALE: 1/4" = 1\'-0"';

function decide(model: ModelState, command: Command, allow: (feature: string) => boolean = () => false) {
  return withUpgradePolicy(allow, () => executeCommand(model, command, { actorId: "tester", at: "2026-11-30T00:00:00.000Z" }));
}

function commit(model: ModelState, command: Command, allow?: (feature: string) => boolean): ModelState {
  const r = decide(model, command, allow);
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return r.model;
}

function sheetModel(): ModelState {
  let m: ModelState = { modelId: "viewport-title", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "create_view", viewId: "v-1", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 } });
  m = commit(m, { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Floor Plan" });
  m = commit(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-1", center: { x: 300, y: 250 }, scale: 48 });
  return m;
}

const readsTitle = (feature: string) => feature === VIEWPORT_TITLE_VISIBILITY_FEATURE;

function texts(model: ModelState): string[] {
  return buildSheetSceneFor(model, "sh-1", { projectName: "P" }).primitives.filter((p): p is Extract<Primitive, { kind: "text" }> => p.kind === "text").map((p) => p.text);
}

describe("viewport title visibility", () => {
  it("prints the view name and scale when the switches are absent, and hides each one on its own", () => {
    const placed = sheetModel();
    const vp = placed.elements["vp-1"];
    if (vp?.kind !== "viewport") throw new Error("expected viewport");
    expect(vp.showTitle).toBeUndefined();
    expect(vp.showScale).toBeUndefined();
    expect(texts(placed)).toEqual(expect.arrayContaining([TITLE, SCALE]));

    const nameOff = commit(placed, { type: "set_viewport_title", viewportId: "vp-1", showTitle: false }, readsTitle);
    expect(texts(nameOff)).not.toContain(TITLE);
    expect(texts(nameOff)).toContain(SCALE);

    const scaleOff = commit(placed, { type: "set_viewport_title", viewportId: "vp-1", showScale: false }, readsTitle);
    expect(texts(scaleOff)).toContain(TITLE);
    expect(texts(scaleOff)).not.toContain(SCALE);

    const bothOff = commit(nameOff, { type: "set_viewport_title", viewportId: "vp-1", showScale: false }, readsTitle);
    expect(texts(bothOff)).not.toContain(TITLE);
    expect(texts(bothOff)).not.toContain(SCALE);
    const hidden = bothOff.elements["vp-1"];
    if (hidden?.kind !== "viewport") throw new Error("expected viewport");
    expect(hidden.showTitle).toBe(false);
    expect(hidden.showScale).toBe(false);
    expect(toDocumentRecord(hidden)).toMatchObject({ kind: "viewport", showTitle: false, showScale: false });

    const shown = commit(bothOff, { type: "set_viewport_title", viewportId: "vp-1", showTitle: true, showScale: true }, readsTitle);
    expect(texts(shown)).toEqual(expect.arrayContaining([TITLE, SCALE]));
  });

  it("refuses the switches on an older server, still moves the title, and keeps one view on one sheet", () => {
    const placed = sheetModel();
    const refused = decide(placed, { type: "set_viewport_title", viewportId: "vp-1", showScale: false });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.message).toMatch(/older version/);
    expect(texts(placed)).toEqual(expect.arrayContaining([TITLE, SCALE]));

    const moved = decide(placed, { type: "set_viewport_title", viewportId: "vp-1", titleOffsetMm: { x: 12, y: 6 } });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    const vp = moved.model.elements["vp-1"];
    if (vp?.kind !== "viewport") throw new Error("expected viewport");
    expect(vp.titleOffsetMm).toEqual({ x: 12, y: 6 });
    expect(vp.showTitle).toBeUndefined();
    expect(vp.showScale).toBeUndefined();
    expect(texts(moved.model)).toEqual(expect.arrayContaining([TITLE, SCALE]));

    const withSheet = commit(placed, { type: "create_sheet", sheetId: "sh-2", number: "A-102", name: "Second" });
    const again = decide(withSheet, { type: "place_viewport", viewportId: "vp-2", sheetId: "sh-2", viewId: "v-1", center: { x: 200, y: 200 } });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.message).toMatch(/one sheet/);
    const sheet = withSheet.elements["sh-1"];
    if (sheet?.kind !== "sheet") throw new Error("expected sheet");
    expect(sheet.viewIds).toEqual(["v-1"]);
    expect(withSheet.elements["vp-2"]).toBeUndefined();
  });

  it("advertises documents:viewport_title_visibility to clients and servers", () => {
    expect(VIEWPORT_TITLE_VISIBILITY_FEATURE).toBe("documents:viewport_title_visibility");
    expect(PROTOCOL_FEATURES.viewportTitleVisibility).toBe(VIEWPORT_TITLE_VISIBILITY_FEATURE);
    expect(CLIENT_FEATURES).toContain(VIEWPORT_TITLE_VISIBILITY_FEATURE);
    expect(SERVER_FEATURES).toContain(VIEWPORT_TITLE_VISIBILITY_FEATURE);
    expect(clientProtocol().features).toContain(VIEWPORT_TITLE_VISIBILITY_FEATURE);
    expect(serverProtocol().features).toContain(VIEWPORT_TITLE_VISIBILITY_FEATURE);
    expect(clientProtocol().features.length).toBeLessThanOrEqual(200);
    expect(serverProtocol().features.length).toBeLessThanOrEqual(200);
  });
});
