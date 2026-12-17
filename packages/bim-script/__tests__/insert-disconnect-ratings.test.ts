/**
 * @jest-environment node
 *
 * `electrical.insertDisconnect` and `ratingA` (#1318): the option sizes the switch, it never
 * changes an existing circuit's breaker (alone or shared), the call refuses a switch rated
 * below it or fuses above it, and the reference example passes `electrical.check`.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const runWithFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

function emptyModel(): ModelState {
  return { modelId: "insert-disc-ratings", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

interface LinkSummary {
  readonly id: string;
  readonly sourceId: string;
  readonly positions: readonly number[];
  readonly members: readonly string[];
  readonly ratingA: number | undefined;
}

/** Runs `body` on a fresh level with one 480 V panel, returning the script's reports by label. */
async function run(body: (ctx: ScriptContext, panel: { id: string }) => void): Promise<Record<string, unknown>> {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["service_link"] },
    parameters: {},
    run(ctx) {
      building.level(ctx, { name: "L1", elevation: units.ft(0) });
      const panel = equipment.place(ctx, { level: "L1", type: "builtin:panelboard-225-480@2", at: { x: units.ft(0), y: units.ft(0) }, mark: "HP-1" });
      body(ctx, panel);
    },
  });
  const model = emptyModel();
  const out = await runWithFeatures(() =>
    runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:insert-disconnect-ratings" }),
  );
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  // The edits apply cleanly to the model.
  let m = model;
  for (const batch of out.batches) {
    for (const cmd of batch.commands) {
      const res = runWithFeatures(() => executeCommand(m, cmd));
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      m = res.model;
    }
  }
  return Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value]));
}

const rtu = (ctx: ScriptContext, mark: string, x: number) =>
  equipment.place(ctx, { level: "L1", type: "builtin:rtu-5-ton@1", at: { x: units.ft(x), y: units.ft(20) }, mark });

const POSITIONS: Record<string, number[]> = { "ckt-a": [1, 3, 5], "ckt-b": [2, 4, 6], "ckt-c": [7, 9, 11] };
const circuit = (ctx: ScriptContext, id: string, panel: { id: string }, members: readonly { id: string }[], ratingA: number) =>
  ctx.edit({ type: "create_service_link", linkId: id, sourceId: panel.id, positions: POSITIONS[id]!, members: members.map((u) => ({ elementId: u.id })), electrical: { ratingA } });

const checkItems = (ctx: ScriptContext): string[] =>
  ((ctx.read("electrical.check", { nec_edition: "2023" }) as { items: { severity: string; says: string }[] }).items).map((i) => `${i.severity}: ${i.says}`);

const linksOf = (ctx: ScriptContext): LinkSummary[] =>
  (ctx.model.ofKind("service_link") as unknown as { id: string; source: { elementId: string; positions: number[] }; members: { elementId: string }[]; electrical?: { ratingA?: number } }[]).map(
    (l) => ({ id: l.id, sourceId: l.source.elementId, positions: l.source.positions, members: l.members.map((mm) => mm.elementId), ratingA: l.electrical?.ratingA }),
  );

const attempt = (fn: () => unknown): unknown => {
  try {
    return fn();
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};

describe("electrical.insertDisconnect ratingA (#1318)", () => {
  it("keeps the 20 A breaker whether or not the unit shared its circuit, and electrical.check stays clean", async () => {
    const r = await run((ctx, panel) => {
      const [a, b, c] = [rtu(ctx, "RTU-1", 0), rtu(ctx, "RTU-2", 20), rtu(ctx, "RTU-3", 40)];
      circuit(ctx, "ckt-a", panel, [a], 20);
      circuit(ctx, "ckt-b", panel, [b, c], 20);
      ctx.report("ids", { a: a.id, b: b.id, c: c.id, panel: panel.id });
      ctx.report("A", electrical.insertDisconnect(ctx, a, { ratingA: 30 }));
      ctx.report("B", electrical.insertDisconnect(ctx, b, { ratingA: 30 }));
      ctx.report("links", linksOf(ctx));
      ctx.report("check", checkItems(ctx));
    });
    const ids = r.ids as { a: string; b: string; c: string; panel: string };
    const A = r.A as { typeId: string; upstreamLinkId: string; notes: string[] };
    const B = r.B as { typeId: string; upstreamLinkId: string; disconnectId: string; notes: string[] };
    const links = r.links as LinkSummary[];
    const byId = (id: string) => links.find((l) => l.id === id);

    expect(A.typeId).toBe("builtin:disconnect-nf-30-480@1");
    expect(A.notes).toEqual([]);
    expect(byId("ckt-a")).toMatchObject({ positions: [1, 3, 5], members: [expect.stringMatching(/^disc-/)], ratingA: 20 });

    // The shared case: RTU-2 moves to its own circuit, at the shared circuit's 20 A, not ratingA's 30 A.
    expect(B.typeId).toBe("builtin:disconnect-nf-30-480@1");
    expect(byId(B.upstreamLinkId)).toMatchObject({ sourceId: ids.panel, members: [B.disconnectId], ratingA: 20 });
    expect(byId("ckt-b")).toMatchObject({ members: [ids.c], ratingA: 20 });
    expect(B.notes).toHaveLength(1);
    expect(B.notes[0]).toContain("RTU-2 shared circuit ckt-b");
    expect(B.notes[0]).toContain("20 A");

    expect(r.check).toEqual([]);
  });

  it("refuses a rating no built-in switch carries, and fuses above ratingA, without editing the model", async () => {
    const r = await run((ctx, panel) => {
      const [a, b] = [rtu(ctx, "RTU-1", 0), rtu(ctx, "RTU-2", 20)];
      circuit(ctx, "ckt-a", panel, [a], 20);
      circuit(ctx, "ckt-b", panel, [b], 20);
      ctx.report("D", attempt(() => electrical.insertDisconnect(ctx, a, { ratingA: 200 })));
      ctx.report("D fused", attempt(() => electrical.insertDisconnect(ctx, a, { ratingA: 200, fused: true })));
      ctx.report("C", attempt(() => electrical.insertDisconnect(ctx, b, { ratingA: 30, fused: true })));
      ctx.report("fused, circuit's 20 A", attempt(() => electrical.insertDisconnect(ctx, b, { fused: true })));
      ctx.report("typeId below", attempt(() => electrical.insertDisconnect(ctx, a, { ratingA: 45, typeId: "builtin:disconnect-nf-30-480@1" })));
      ctx.report("typeId fuses above", attempt(() => electrical.insertDisconnect(ctx, b, { ratingA: 30, typeId: "builtin:disconnect-fused-60-480@1" })));
      ctx.report("links", linksOf(ctx));
    });
    expect((r.D as { error: string }).error).toMatch(/No built-in non-fused disconnect fits 200 A for RTU-1 \(the built-in ones are 30 A, 60 A\)/);
    expect((r["D fused"] as { error: string }).error).toMatch(/No built-in fused disconnect fits 200 A/);
    expect((r.C as { error: string }).error).toMatch(/No built-in fused disconnect fits 30 A for RTU-2 \(the built-in ones are 60 A with 40 A fuses, 100 A with 80 A fuses\)/);
    expect((r["fused, circuit's 20 A"] as { error: string }).error).toMatch(/fits 20 A/);
    expect((r["typeId below"] as { error: string }).error).toMatch(/30 A switch, below the 45 A asked for RTU-1/);
    expect((r["typeId fuses above"] as { error: string }).error).toMatch(/40 A fuses, above the 30 A asked for RTU-2/);
    // Nothing was placed or re-routed.
    expect((r.links as LinkSummary[]).map((l) => l.id).sort()).toEqual(["ckt-a", "ckt-b"]);
  });

  it("picks the smallest switch rated for ratingA and says when its fuses are below it", async () => {
    const r = await run((ctx, panel) => {
      const [a, b, c] = [rtu(ctx, "RTU-1", 0), rtu(ctx, "RTU-2", 20), rtu(ctx, "RTU-3", 40)];
      circuit(ctx, "ckt-a", panel, [a], 20);
      circuit(ctx, "ckt-b", panel, [b], 20);
      circuit(ctx, "ckt-c", panel, [c], 20);
      ctx.report("45", electrical.insertDisconnect(ctx, a, { ratingA: 45 }));
      ctx.report("60 fused", electrical.insertDisconnect(ctx, b, { ratingA: 60, fused: true }));
      ctx.report("90 fused", electrical.insertDisconnect(ctx, c, { ratingA: 90, fused: true }));
      ctx.report("links", linksOf(ctx));
    });
    const links = r.links as LinkSummary[];
    expect((r["45"] as { typeId: string }).typeId).toBe("builtin:disconnect-nf-60-480@1");
    const f60 = r["60 fused"] as { typeId: string; notes: string[] };
    expect(f60.typeId).toBe("builtin:disconnect-fused-60-480@1");
    expect(f60.notes).toEqual([expect.stringContaining("SD-RTU-2 has 40 A fuses (from builtin:disconnect-fused-60-480@1), below the 60 A asked for")]);
    const f90 = r["90 fused"] as { typeId: string; notes: string[] };
    expect(f90.typeId).toBe("builtin:disconnect-fused-100-480@1");
    expect(f90.notes).toEqual([expect.stringContaining("80 A fuses")]);
    // Every panel breaker kept its 20 A.
    for (const id of ["ckt-a", "ckt-b", "ckt-c"]) expect(links.find((l) => l.id === id)?.ratingA).toBe(20);
  });

  it("uses ratingA as the breaker of a new circuit from sourceId when the unit had none", async () => {
    const r = await run((ctx, panel) => {
      const a = rtu(ctx, "RTU-1", 0);
      ctx.report("ids", { panel: panel.id });
      ctx.report("out", electrical.insertDisconnect(ctx, a, { ratingA: 20, sourceId: panel.id }));
      ctx.report("links", linksOf(ctx));
      ctx.report("check", checkItems(ctx));
    });
    const out = r.out as { upstreamLinkId: string; notes: string[] };
    const up = (r.links as LinkSummary[]).find((l) => l.id === out.upstreamLinkId);
    expect(up).toMatchObject({ sourceId: (r.ids as { panel: string }).panel, ratingA: 20 });
    expect(out.notes).toEqual([]);
    expect(r.check).toEqual([]);
  });

  it("the reference example passes electrical.check before and after insertDisconnect", async () => {
    // Mirrors the `electrical.insertDisconnect` entry in reference-entries.ts.
    const r = await run((ctx, hp) => {
      const unit = rtu(ctx, "RTU-1", 20);
      ctx.edit({ type: "create_service_link", linkId: "ckt-rtu", sourceId: hp.id, positions: [1, 3, 5], members: [{ elementId: unit.id }], electrical: { ratingA: 20 } });
      ctx.report("before", checkItems(ctx));
      ctx.report("out", electrical.insertDisconnect(ctx, unit, { ratingA: 30 }));
      ctx.report("after", checkItems(ctx));
    });
    expect(r.before).toEqual([]);
    expect((r.out as { typeId: string }).typeId).toBe("builtin:disconnect-nf-30-480@1");
    expect(r.after).toEqual([]);
  });
});
