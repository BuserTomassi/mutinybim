/**
 * @jest-environment node
 *
 * Site geographic location, climate reference, design-day conditions,
 * barometric pressure derivation, and typed custom quantity channels.
 */
import { measure, measureIn } from "@permitzip/bim-units";
import {
  SITE_ID,
  SITE_LOCATION_FEATURE,
  STANDARD_BAROMETRIC_PRESSURE_PA,
  aggregateBagMeasures,
  applyChangeset,
  bagChannel,
  canonicalJson,
  commandSchema,
  executeCommand,
  gatedRecordFeatures,
  planCommit,
  setBagChannel,
  siteBarometricPressurePa,
  siteElevationMm,
  siteOf,
  withUpgradePolicy,
  type Changeset,
  type ModelState,
  type TypedCustomChannel,
} from "../src";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { THERMAL_LOAD_CHANNELS } from "@permitzip/bim-pack-mechanical";

type RawCommand = { readonly type: string } & Record<string, unknown>;
const NOW = () => "2026-12-01T00:00:00.000Z";
const AVERY = { id: "avery", name: "Avery", kind: "human" as const };
let seq = 0;

function commit(model: ModelState, command: RawCommand, log: Changeset[] = []): { model: ModelState; changeset: Changeset } {
  seq += 1;
  const req = {
    idempotencyKey: `site-loc-${seq}`,
    baseRevision: model.revision,
    actor: AVERY,
    command: commandSchema.parse(command),
    clientSessionId: "tab-avery",
  };
  const d = withUpgradePolicy((f) => f === SITE_LOCATION_FEATURE, () => planCommit(model, [], req, NOW, log));
  if (!d.ok) throw new Error(`${command.type} refused: ${d.error.message}`);
  expect(canonicalJson(applyChangeset(model, d.changeset))).toBe(canonicalJson(d.model));
  return { model: d.model, changeset: d.changeset };
}

describe("site geographic location, climate, and design conditions", () => {
  it("defaults to sea-level barometric pressure when unset", () => {
    const site = siteOf(createDemoModel());
    expect(site.location).toBeUndefined();
    expect(siteElevationMm(site)).toBe(0);
    expect(siteBarometricPressurePa(site)).toBeCloseTo(STANDARD_BAROMETRIC_PRESSURE_PA, 2);
  });

  it("commits location, climate, and designConditions and derives ISA barometric pressure", () => {
    const start = createDemoModel();
    const { model } = commit(start, {
      type: "set_site_location",
      location: {
        latitudeDeg: 39.7392,
        longitudeDeg: -104.9903,
        elevationMm: 1_609_344, // 5,280 ft (Denver, CO)
        timeZoneOffsetHours: -7,
        label: "Denver, CO",
      },
      climate: {
        climateZone: "5B",
        stationId: "KDEN",
        stationName: "Denver Intl AP",
        weatherAssetRef: "epw:USA_CO_Denver.Intl.AP.725650_TMY3.epw",
      },
      designConditions: [
        { id: "summer-0.4", label: "Summer 0.4%", season: "summer", dryBulbC: 34.4, wetBulbC: 15.8, dailyRangeC: 15.2, month: 7, day: 21 },
        { id: "winter-99.6", label: "Winter 99.6%", season: "winter", dryBulbC: -17.2, month: 1, day: 21 },
      ],
    });

    const site = siteOf(model);
    expect(model.elements[SITE_ID]?.kind).toBe("site");
    expect(site.location?.label).toBe("Denver, CO");
    expect(site.climate?.climateZone).toBe("5B");
    expect(site.designConditions).toHaveLength(2);
    // Denver at 1609 m is ~83,440 Pa (ASHRAE Fundamentals Chapter 1)
    const p = siteBarometricPressurePa(site);
    expect(p).toBeGreaterThan(83_000);
    expect(p).toBeLessThan(84_000);

    // Subsequent true-north edit preserves location/climate/designConditions
    const afterNorth = commit(model, { type: "set_true_north", angleDeg: 18 }).model;
    expect(siteOf(afterNorth).trueNorthDeg).toBe(18);
    expect(siteOf(afterNorth).location?.label).toBe("Denver, CO");
    expect(siteOf(afterNorth).climate?.stationId).toBe("KDEN");
    expect(siteOf(afterNorth).designConditions).toHaveLength(2);

    // Explicit null clears fields cleanly
    const cleared = commit(afterNorth, { type: "set_site_location", climate: null, designConditions: null }).model;
    expect(siteOf(cleared).location?.label).toBe("Denver, CO");
    expect(siteOf(cleared).climate).toBeUndefined();
    expect(siteOf(cleared).designConditions).toBeUndefined();
  });

  it("refuses wetBulbC > dryBulbC, duplicate ids, and older servers lacking site:location", () => {
    const start = createDemoModel();
    const badWb = withUpgradePolicy((f) => f === SITE_LOCATION_FEATURE, () =>
      executeCommand(
        start,
        commandSchema.parse({
          type: "set_site_location",
          designConditions: [{ id: "bad", label: "Bad", season: "summer", dryBulbC: 30, wetBulbC: 32 }],
        }),
      ),
    );
    expect(badWb.ok).toBe(false);

    const dup = withUpgradePolicy((f) => f === SITE_LOCATION_FEATURE, () =>
      executeCommand(
        start,
        commandSchema.parse({
          type: "set_site_location",
          designConditions: [
            { id: "same", label: "A", season: "summer", dryBulbC: 35 },
            { id: "same", label: "B", season: "winter", dryBulbC: -5 },
          ],
        }),
      ),
    );
    expect(dup.ok).toBe(false);

    const gated = withUpgradePolicy(() => false, () =>
      executeCommand(
        start,
        commandSchema.parse({
          type: "set_site_location",
          location: { latitudeDeg: 37.54, longitudeDeg: -77.44 },
        }),
      ),
    );
    expect(gated.ok).toBe(false);
    if (!gated.ok) expect(gated.error.message).toContain("older version");
    expect(SITE_LOCATION_FEATURE).toBe("site:location");
    expect(gatedRecordFeatures()).toContain(SITE_LOCATION_FEATURE);
  });
});

describe("typed custom quantity channels", () => {
  it("stores, reads, converts, and sums thermal_power channels on QuantityBag", () => {
    const bagA = setBagChannel(undefined, THERMAL_LOAD_CHANNELS.coolingSensible, measure("thermal_power", 18_000, "Btu/h"));
    const bagB = setBagChannel(undefined, THERMAL_LOAD_CHANNELS.coolingSensible, measure("thermal_power", 1.5, "ton_r"));

    const mA = bagChannel(bagA, THERMAL_LOAD_CHANNELS.coolingSensible);
    expect(mA).not.toBeNull();
    if (mA) expect(measureIn(mA, "Btu/h")).toBeCloseTo(18_000, 1);

    // 18,000 Btu/h + 1.5 tons (18,000 Btu/h) = 36,000 Btu/h = 3.0 tons
    const total = aggregateBagMeasures([bagA, bagB], THERMAL_LOAD_CHANNELS.coolingSensible.name, "thermal_power", "sum");
    expect(total).not.toBeNull();
    if (total) {
      expect(measureIn(total, "Btu/h")).toBeCloseTo(36_000, 1);
      expect(measureIn(total, "ton_r")).toBeCloseTo(3.0, 4);
    }

    // Rejects mismatched measure kind
    const wrongChannel: TypedCustomChannel = { name: "x", kind: "thermal_power", unit: "Btu/h", add: "sum" };
    expect(() => setBagChannel(undefined, wrongChannel, measure("flow_air", 100, "cfm"))).toThrow(/expects kind/);
  });
});
