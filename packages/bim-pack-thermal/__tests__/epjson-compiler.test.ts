// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for the deterministic EnergyPlus 26.1 epJSON compiler and structural validator (#306).
 */
import {
  asElementId,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { runPackConformance } from "@permitzip/bim-pack";
import {
  compileModelToEpJson,
  THERMAL_EPJSON_EXPORT_TARGET,
  THERMAL_PACK,
  validateEpJsonDocument,
} from "../src";

function buildThermalModel(opts?: { nonConvex?: boolean; legacyGlazing?: boolean }): ModelState {
  let model: ModelState = { modelId: "m-thermal-epjson", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({
    type: "set_site_location",
    location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, elevationMm: 49987.2, timeZoneOffsetHours: -5, label: "Richmond, VA" },
    climate: { climateZone: "4A", stationId: "KRIC", stationName: "Richmond Intl AP" },
    designConditions: [
      { id: "summer-rtu", label: "Summer 0.4% RTU DB", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, dailyRangeC: 11.1, month: 7, day: 21 },
      { id: "summer-doas", label: "Summer 0.4% DOAS Enthalpy", season: "summer", basis: "peak_enthalpy", dryBulbC: 32.2, enthalpyKJPerKg: 92, month: 7, day: 21 },
      { id: "winter-99.6", label: "Winter 99.6% Heating", season: "winter", basis: "heating_dry_bulb", dryBulbC: -10, month: 1, day: 21 },
    ],
  });
  apply({
    type: "create_elements",
    idPrefix: "w",
    levelId: asElementId("L1"),
    kind: "wall",
    points: [
      { x: 0, y: 0 },
      { x: 6000, y: 0 },
      { x: 6000, y: 4000 },
      { x: 0, y: 4000 },
    ],
    closed: true,
    size: { thicknessMm: 200, heightMm: 3000 },
  });
  apply({
    type: "place_space_in_walls",
    spaceId: asElementId("sp-101"),
    levelId: asElementId("L1"),
    seed: { x: 3000, y: 2000 },
    number: "101",
    name: "Office",
  });
  apply({
    type: "create_hosted",
    elementId: asElementId("win-1"),
    kind: "opening",
    openingType: "window",
    hostId: asElementId("w-1"),
    s: 3000,
    side: 1,
    size: { widthMm: 2000, heightMm: 1500 },
    values: opts?.legacyGlazing ? { "thermal.u_value": "U-0.28", "thermal.shgc": 0.36 } : { "thermal.u_value": 1.6, "thermal.shgc": 0.36 },
  });
  if (opts?.nonConvex) {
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
            { x: 8000, y: 0 },
            { x: 16000, y: 0 },
            { x: 16000, y: 5000 },
            { x: 12000, y: 5000 },
            { x: 12000, y: 10000 },
            { x: 8000, y: 10000 },
          ],
        },
      ],
    });
  }
  return model;
}

describe("@permitzip/bim-pack-thermal epJSON compiler & validator (#306)", () => {
  it("passes pack conformance and registers thermal.epjson export target", () => {
    const conformance = runPackConformance(THERMAL_PACK);
    expect(conformance.problems).toEqual([]);
    expect(conformance.ok).toBe(true);
    expect(THERMAL_EPJSON_EXPORT_TARGET.id).toBe("thermal.epjson");
    expect(THERMAL_EPJSON_EXPORT_TARGET.extension).toBe(".epjson");
  });

  it("compiles a multi-design-day model to byte-for-byte deterministic, schema-valid epJSON 26.1", () => {
    const model = buildThermalModel({ legacyGlazing: true });
    const a = compileModelToEpJson(model);
    const b = compileModelToEpJson(model);
    expect(a.jsonText).toBe(b.jsonText);

    const validation = validateEpJsonDocument(a.epJson);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);

    // Multi-design-day compilation (RTU DB + DOAS Peak Enthalpy + Winter)
    const dds = a.epJson["SizingPeriod:DesignDay"] as Record<string, unknown>;
    expect(Object.keys(dds).length).toBe(3);

    // Legacy text glazing U-value ("U-0.28") converted & flagged in warnings
    expect(a.warnings.some((w) => w.includes("U-0.28") || w.toLowerCase().includes("legacy"))).toBe(true);

    // Export target emits identical deterministic UTF-8 bytes
    const exp = THERMAL_EPJSON_EXPORT_TARGET.write({
      model,
      project: { id: "p-1", name: "Thermal Test" },
      timeStamp: "2026-12-01T00:00:00Z",
      scope: { kind: "model" },
    });
    expect(new TextDecoder().decode(exp.bytes)).toBe(a.jsonText);
  });

  it("automatically switches Building solar_distribution to FullExterior when a non-convex space exists", () => {
    const convex = compileModelToEpJson(buildThermalModel({ nonConvex: false }));
    const nonConvex = compileModelToEpJson(buildThermalModel({ nonConvex: true }));

    const bConvex = Object.values(convex.epJson["Building"] as Record<string, Record<string, unknown>>)[0];
    const bNonConvex = Object.values(nonConvex.epJson["Building"] as Record<string, Record<string, unknown>>)[0];
    expect(bConvex?.solar_distribution).toBe("FullInteriorAndExterior");
    expect(bNonConvex?.solar_distribution).toBe("FullExterior");
    expect(nonConvex.warnings.some((w) => w.includes("DESIGN STUDIO") || w.includes("sp-104"))).toBe(true);
    expect(validateEpJsonDocument(nonConvex.epJson).ok).toBe(true);
  });

  it("fails schema validation loudly on broken zone/construction references", () => {
    const broken = {
      Version: { "Version 1": { version_identifier: "26.1" } },
      Building: { "Building 1": { north_axis: 0, solar_distribution: "FullExterior" } },
      GlobalGeometryRules: { "GlobalGeometryRules 1": { starting_vertex_position: "UpperLeftCorner", vertex_entry_direction: "Counterclockwise", coordinate_system: "Relative" } },
      "Site:Location": { Site: { latitude: 37.5, longitude: -77.4, time_zone: -5, elevation: 50 } },
      "SizingPeriod:DesignDay": { DD1: { month: 7, day_of_month: 21, maximum_dry_bulb_temperature: 35, barometric_pressure: 100725 } },
      Zone: { Z1: {} },
      "BuildingSurface:Detailed": {
        BadSurf: {
          surface_type: "Wall",
          construction_name: "MISSING_CONSTRUCTION",
          zone_name: "MISSING_ZONE",
          outside_boundary_condition: "Outdoors",
          vertices: [
            { vertex_x_coordinate: 0, vertex_y_coordinate: 0, vertex_z_coordinate: 0 },
            { vertex_x_coordinate: 1, vertex_y_coordinate: 0, vertex_z_coordinate: 0 },
          ],
        },
      },
    };
    const res = validateEpJsonDocument(broken);
    expect(res.ok).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(2);
  });
});
