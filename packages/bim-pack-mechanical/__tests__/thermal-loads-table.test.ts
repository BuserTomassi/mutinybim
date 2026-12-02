// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for live Sheet M-301 HVAC Loads and Psychrometric Coil block tables (#307).
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  HVAC_LOADS_TABLE_KIND,
  PSYCHROMETRIC_COIL_TABLE_KIND,
  renderHvacLoadsTable,
  renderPsychrometricCoilTable,
  THERMAL_BLOCK_TABLES,
} from "../src/blocks/thermal-loads-table";

function makeModelWithLoads(): ModelState {
  let model: ModelState = { modelId: "m-sheet-307", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({
    type: "set_site_location",
    location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, elevationMm: 49987.2, timeZoneOffsetHours: -5, label: "Richmond, VA" },
    climate: { climateZone: "4A", stationId: "KRIC" },
    designConditions: [
      { id: "summer-db", label: "Summer 0.4% RTU DB", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 },
      { id: "summer-doas", label: "Summer 0.4% DOAS Enthalpy", season: "summer", basis: "peak_enthalpy", dryBulbC: 32.2, enthalpyKJPerKg: 92, month: 7, day: 21 },
      { id: "winter-db", label: "Winter 99.6% Heating", season: "winter", basis: "heating_dry_bulb", dryBulbC: -10, month: 1, day: 21 },
    ],
  });
  apply({
    type: "create_space",
    spaces: [
      {
        spaceId: asElementId("sp-104"),
        levelId: asElementId("L1"),
        number: "104",
        name: "DESIGN STUDIO",
        ceilingHeightMm: 3353,
        outline: [
          { x: 0, y: 0 },
          { x: 8000, y: 0 },
          { x: 8000, y: 4000 },
          { x: 4000, y: 4000 },
          { x: 4000, y: 8000 },
          { x: 0, y: 8000 },
        ],
      },
    ],
  });
  apply({
    type: "create_load",
    loads: [
      {
        id: asElementId("lp-104"),
        anchor: { kind: "space", id: asElementId("sp-104") },
        basis: "calc",
        source: { kind: "calc", ref: "thermal:test:1" },
        values: {
          cfm: 640,
          custom: [
            { name: "hvac.cooling_sensible", value: 4220, unit: "W", add: "sum" },
            { name: "hvac.cooling_latent", value: 1172, unit: "W", add: "sum" },
            { name: "hvac.cooling_total", value: 5392, unit: "W", add: "sum" },
            { name: "hvac.heating_total", value: 4513, unit: "W", add: "sum" },
            { name: "hvac.supply_airflow", value: 0.302, unit: "m3/s", add: "sum" },
          ],
        },
      },
    ],
  });
  return model;
}

describe("Sheet M-301 HVAC Loads & Psychrometric Coil block tables (#307)", () => {
  it("exports both block table definitions with canonical kinds", () => {
    expect(THERMAL_BLOCK_TABLES.map((t) => t.kind)).toEqual([HVAC_LOADS_TABLE_KIND, PSYCHROMETRIC_COIL_TABLE_KIND]);
  });

  it("renders HVAC loads schedule with total tons, ft2/ton, site metadata, and non-convex alert", () => {
    const model = makeModelWithLoads();
    const block = renderHvacLoadsTable(model, { kind: "model" });
    expect(block.text).toContain("DESIGN STUDIO");
    expect(block.text).toContain("TOTAL / SUMMARY");
    expect(block.text).toContain("Richmond, VA");
    expect(block.text).toContain("Non-convex");
    expect(block.dependsOn).toContain("sp-104");
  });

  it("renders Psychrometric & Coil schedule comparing RTU DB vs DOAS Peak Enthalpy at site pressure", () => {
    const model = makeModelWithLoads();
    const block = renderPsychrometricCoilTable(model, { kind: "model" });
    expect(block.text).toContain("Summer 0.4% RTU DB");
    expect(block.text).toContain("Summer 0.4% DOAS Enthalpy");
    expect(block.text).toContain("Winter 99.6% Heating");
    expect(block.text).toContain("Richmond, VA");
  });
});
