/**
 * @jest-environment node
 *
 * #1316: a gas main fed through the kit's starter gas meter: the flow stored on each
 * piece of the main should agree with the load plumbing.gasReport puts on it.
 */
import { resolve } from "node:path";
import { runExample } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");

const SCRIPT = `
import { defineScript, units, routes, building, equipment, plumbing } from "@permitzip/bim-script";
const ft = units.ft;
const inch = units.in;
export default defineScript({
  kind: "layout",
  reads: { levels: true, calc: ["plumbing.gas_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const system = { id: "gas-1", kind: "natural_gas" as const, name: "Natural gas 1" };
    const size = routes.pipe(inch(1.25), "black_steel");
    const meter = equipment.place(ctx, { id: "gm-1", level, type: "builtin:plumbing-gas-meter@1", at: { x: ft(10), y: ft(20) }, height: ft(8), mark: "GM-1" });
    routes.along(ctx, { id: "svc1", level, domain: "pipe", size, system, from: routes.atConnector(meter.id, "in"), points: [{ x: ft(2), y: ft(20) }] });
    const main = routes.along(ctx, { id: "main1", level, domain: "pipe", size, system, from: routes.atConnector(meter.id, "out"), points: [{ x: ft(20), y: ft(20) }, { x: ft(20), y: ft(35) }, { x: ft(40), y: ft(35) }], capEnd: true });
    const range = equipment.place(ctx, { id: "gr-1", level, type: "builtin:plumbing-gas-range@1", at: { x: ft(26), y: ft(29) }, mark: "GR-1" });
    const fryer = equipment.place(ctx, { id: "gf-1", level, type: "builtin:plumbing-gas-fryer@1", at: { x: ft(34), y: ft(29) }, mark: "GF-1" });
    routes.connectInto(ctx, { from: [{ elementId: range.id, port: "g" }, { elementId: fryer.id, port: "g" }], into: main.segment(3) });
    const report = plumbing.gasReport(ctx, "gas-1", { fuelGasEdition: "2021" });
    const first: Record<string, number> = {};
    for (const z of report.zones as any[]) for (const s of z.segments ?? []) if (s.elementId && !(s.elementId in first)) first[s.elementId] = s.loadMbh;
    ctx.report("gasReport", { zones: (report.zones as any[]).map((z) => z.label), loadMbh: first });
  },
});
`;

describe("a gas main fed through the starter gas meter", () => {
  it("stores on each piece of the main the load plumbing.gasReport puts on it", async () => {
    const { model, report } = await runExample(SCRIPT, { repoRoot: REPO_ROOT, modelId: "gas-meter-flow-root" });
    const flow = (id: string) => (model.elements[id] as { flow?: number } | undefined)?.flow;
    const gas = report?.find((r) => r.label === "gasReport")?.value as { zones: string[]; loadMbh: Record<string, number> };
    // plumbing.gasReport counts from the meter, and every piece of the main carries both appliances.
    expect(gas.zones).toEqual(["From GM-1, 7 in. w.c."]);
    expect(["main1-s1", "main1-s2", "main1-s3"].map((id) => gas.loadMbh[id])).toEqual([340, 340, 340]);
    // Stored flow on the same pieces. Before #1316 this read [0, 0, 340]: the walk rooted at the main's cap.
    expect(["main1-s1", "main1-s2", "main1-s3"].map(flow)).toEqual([340, 340, 340]);
  }, 120_000);
});
