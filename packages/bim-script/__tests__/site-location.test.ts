/**
 * @jest-environment node
 *
 * Script-level site geographic location, climate reference, and design-day
 * authoring via `building.setSiteLocation` and `building.siteLocation`.
 */
import { SITE_LOCATION_FEATURE } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { building, defineScript, runScript, sliceModel, units, type ScriptReport } from "../src";

describe("building.setSiteLocation and building.siteLocation", () => {
  it("round-trips typed units through set_site_location and computes ISA barometric pressure", async () => {
    const model = createDemoModel();
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        building.setSiteLocation(ctx, {
          location: {
            latitudeDeg: 37.5407,
            longitudeDeg: -77.436,
            elevation: units.ft(164),
            timeZoneOffsetHours: -5,
            label: "Richmond, VA",
          },
          climate: {
            climateZone: "4A",
            stationId: "KRIC",
            stationName: "Richmond Intl AP",
          },
          designConditions: [
            {
              id: "summer-0.4",
              label: "Summer 0.4% Cooling",
              season: "summer",
              dryBulb: units.of("temperature", 95, "degF"),
              wetBulb: units.of("temperature", 76, "degF"),
              dailyRange: units.of("temperature_delta", 20, "delta_degF"),
              month: 7,
              day: 21,
              windSpeed: units.of("velocity", 7.5, "mph"),
            },
            {
              id: "winter-99.6",
              label: "Winter 99.6% Heating",
              season: "winter",
              dryBulb: units.of("temperature", 14, "degF"),
              month: 1,
              day: 21,
            },
          ],
        });
        const site = building.siteLocation(ctx);
        ctx.report("site", site);
        ctx.label("Set Richmond VA site location");
      },
    });

    const out = await runScript(script, {
      slice: sliceModel(model, script.manifest.reads, [], [SITE_LOCATION_FEATURE]),
      values: {},
      scriptHash: "test-site-loc",
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const entry = out.report?.find((r: ScriptReport) => r.label === "site");
    const report = entry?.value as {
      elevationMm: number;
      barometricPressurePa: number;
      location?: { latitudeDeg: number; longitudeDeg: number; label?: string };
      climate?: { climateZone?: string; stationId?: string };
      designConditions: { id: string; dryBulbC: number; wetBulbC?: number; dailyRangeC?: number; windSpeedMPerS?: number }[];
    };
    expect(report.location?.label).toBe("Richmond, VA");
    expect(report.elevationMm).toBeCloseTo(164 * 304.8, 0);
    expect(report.barometricPressurePa).toBeGreaterThan(100_500);
    expect(report.barometricPressurePa).toBeLessThan(101_325);
    expect(report.climate?.climateZone).toBe("4A");
    expect(report.designConditions).toHaveLength(2);
    expect(report.designConditions[0]?.dryBulbC).toBeCloseTo(35.0, 1);
    expect(report.designConditions[0]?.wetBulbC).toBeCloseTo(24.44, 1);
    expect(report.designConditions[0]?.dailyRangeC).toBeCloseTo(11.11, 1);
    expect(report.designConditions[0]?.windSpeedMPerS).toBeCloseTo(3.35, 1);
    expect(report.designConditions[1]?.dryBulbC).toBeCloseTo(-10.0, 1);
  });

  it("refuses a wrong unit kind on temperature", async () => {
    const model = createDemoModel();
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        building.setSiteLocation(ctx, {
          designConditions: [
            { id: "bad", label: "Bad", season: "summer", dryBulb: units.ft(95) },
          ],
        });
      },
    });
    await expect(
      runScript(script, {
        slice: sliceModel(model, script.manifest.reads, [], [SITE_LOCATION_FEATURE]),
        values: {},
        scriptHash: "test-site-bad",
      }),
    ).rejects.toThrow(/temperature measure/);
  });
});
