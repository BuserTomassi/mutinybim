// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for AnalyticalDesignDaySolver, WasmThermalSolver, HttpThermalSolver,
 * and idempotent kernel `load_point` writeback (#306).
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
  AnalyticalDesignDaySolver,
  buildThermalLoadWritebackCommands,
  HttpThermalSolver,
  thermalLoadPointId,
  WasmThermalSolver,
} from "../src";

function makeOfficeModel(): ModelState {
  let model: ModelState = { modelId: "m-solve", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({
    type: "set_site_location",
    location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, elevationMm: 50000, timeZoneOffsetHours: -5, label: "Richmond, VA" },
    climate: { climateZone: "4A", stationId: "KRIC" },
    designConditions: [
      { id: "summer-db", label: "Summer 0.4% DB", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, dailyRangeC: 11.1, month: 7, day: 21 },
      { id: "winter-db", label: "Winter 99.6% DB", season: "winter", basis: "heating_dry_bulb", dryBulbC: -10, month: 1, day: 21 },
    ],
  });
  apply({
    type: "create_elements",
    idPrefix: "w",
    levelId: asElementId("L1"),
    kind: "wall",
    points: [
      { x: 0, y: 0 },
      { x: 8000, y: 0 },
      { x: 8000, y: 5000 },
      { x: 0, y: 5000 },
    ],
    closed: true,
    size: { thicknessMm: 200, heightMm: 3000 },
  });
  apply({
    type: "place_space_in_walls",
    spaceId: asElementId("sp-101"),
    levelId: asElementId("L1"),
    seed: { x: 4000, y: 2500 },
    number: "101",
    name: "Studio",
  });
  apply({
    type: "create_hosted",
    elementId: asElementId("win-1"),
    kind: "opening",
    openingType: "window",
    hostId: asElementId("w-1"),
    s: 4000,
    side: 1,
    size: { widthMm: 3000, heightMm: 1800 },
    values: { "thermal.u_value": 1.8, "thermal.shgc": 0.4 },
  });
  return model;
}

describe("ThermalSolver adapters & load_point writeback (#306)", () => {
  it("runs AnalyticalDesignDaySolver and writes back idempotent calc load_points into the kernel", async () => {
    let model = makeOfficeModel();
    const solver = new AnalyticalDesignDaySolver();
    const res = await solver.solve({ model });
    expect(res.status).toBe("succeeded");
    expect(res.spaces).toHaveLength(1);
    expect(res.totals.coolingTotalW).toBeGreaterThan(500);
    expect(res.totals.heatingTotalW).toBeGreaterThan(500);

    // Apply writeback commands through the real kernel
    const cmds1 = buildThermalLoadWritebackCommands(model, res);
    expect(cmds1.length).toBe(1);
    for (const cmd of cmds1) {
      const exec = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
      expect(exec.ok).toBe(true);
      if (exec.ok) model = exec.model;
    }

    const lp = model.elements[thermalLoadPointId(asElementId("sp-101"))];
    expect(lp?.kind).toBe("load_point");
    if (lp?.kind === "load_point") {
      expect(lp.basis).toBe("calc");
      expect(lp.source?.kind).toBe("calc");
    }

    // Re-running with identical results is idempotent (emits 0 commands)
    expect(buildThermalLoadWritebackCommands(model, res)).toEqual([]);
  });

  it("runs WasmThermalSolver through an injectable headless runtime", async () => {
    const model = makeOfficeModel();
    const solver = new WasmThermalSolver({
      runtime: {
        version: "26.1.0-wasm",
        async run(input) {
          expect(input.epJsonText).toContain('"SizingPeriod:DesignDay"');
          return {
            exitCode: 0,
            summaryJson: {
              spaces: [
                {
                  spaceId: "sp-101",
                  zoneName: "sp-101",
                  coolingSensibleW: 3200,
                  coolingLatentW: 800,
                  coolingTotalW: 4000,
                  heatingTotalW: 3500,
                  supplyAirflowM3PerS: 0.22,
                  outdoorAirM3PerS: 0.04,
                },
              ],
            },
          };
        },
      },
    });
    const res = await solver.solve({ model });
    expect(res.status).toBe("succeeded");
    expect(res.engine).toBe("energyplus_wasm");
    expect(res.totals.coolingTotalW).toBe(4000);
  });

  it("runs HttpThermalSolver against a stateless POST /v1/run worker endpoint", async () => {
    const model = makeOfficeModel();
    const solver = new HttpThermalSolver({
      endpoint: "https://energyplus-worker.example.test",
      fetchFn: async (url, init) => {
        expect(String(url)).toBe("https://energyplus-worker.example.test/v1/run");
        expect(init?.method).toBe("POST");
        const data = {
          engineVersion: "26.1.0-lambda",
          spaces: [
            {
              spaceId: "sp-101",
              zoneName: "sp-101",
              coolingSensibleW: 3100,
              coolingLatentW: 700,
              coolingTotalW: 3800,
              heatingTotalW: 3400,
              supplyAirflowM3PerS: 0.21,
              outdoorAirM3PerS: 0.04,
            },
          ],
        };
        return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) } as unknown as Response;
      },
    });
    const res = await solver.solve({ model });
    expect(res.status).toBe("succeeded");
    expect(res.engine).toBe("energyplus_http");
    expect(res.totals.coolingTotalW).toBe(3800);
  });
});
