/**
 * @jest-environment node
 *
 * Resize the leg after a corner (#1094): the reducer the kernel adds is linked
 * to the elbow's port at the corner, but its body has to start at the elbow's
 * face, and the resized duct past both, so that nothing is drawn inside the
 * elbow. The room check then counts the elbow's reach plus the transition.
 * Fails before the fix: the transition was drawn from the corner, and the
 * resized duct started 2 in. from it, 13 in. inside the elbow.
 */
import { DEFAULT_SETTINGS, executeCommand, validateModel, type Command, type ModelState, type RunFitting, type RunSegment } from "../src";
import { fittingBody, straightPiece } from "../src/routing/fittings/geometry";
import "@permitzip/bim-pack-mechanical";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const ROUND10 = { shape: "round" as const, diameter: 10 * IN };
const ROUND8 = { shape: "round" as const, diameter: 8 * IN };

function model() {
  let head: ModelState = { modelId: "rs", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (c: Command) => {
    const r = executeCommand(head, c);
    if (r.ok) head = r.model;
    return r;
  };
  const ok = (c: Command) => {
    const r = run(c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
  };
  ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  return {
    run,
    ok,
    get head() {
      return head;
    },
    fitting: (id: string) => head.elements[id] as RunFitting,
    seg: (id: string) => head.elements[id] as RunSegment,
  };
}

/** Distance of `p` from `from` along the unit direction `u`. */
const along = (p: { x: number; y: number; z: number }, from: { x: number; y: number; z: number }, u: { x: number; y: number; z: number }) =>
  (p.x - from.x) * u.x + (p.y - from.y) * u.y + (p.z - from.z) * u.z;

describe("resize_stretch beside an elbow that keeps its size (#1094)", () => {
  it("draws the new transition from the elbow's face and starts the resized duct past both", () => {
    const m = model();
    // A 10 in. round duct: 20 ft east, a corner, 20 ft north.
    m.ok({ type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: ROUND10, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }] });
    const reachBefore = fittingBody(m.head.elements, m.fitting("R-f1")).takeoffs.b ?? 0;
    expect(reachBefore).toBeCloseTo(15 * IN, 3);
    expect(straightPiece(m.head.elements, m.seg("R-s2")).start.y).toBeCloseTo(15 * IN, 3);

    m.ok({ type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: ROUND8 });
    expect(validateModel(m.head)).toEqual([]);

    const elbow = m.fitting("R-f1");
    const transition = m.fitting("rs-f1");
    const corner = elbow.position;
    const north = { x: 0, y: 1, z: 0 };
    const elbowReach = fittingBody(m.head.elements, elbow).takeoffs.b ?? 0;
    expect(elbow.ports.every((p) => p.size.shape === "round" && p.size.diameter === 10 * IN)).toBe(true);
    expect(elbowReach).toBeCloseTo(15 * IN, 3);
    // The transition stays linked at the corner, port to port.
    expect(transition.ports.find((p) => p.id === "a")?.link).toEqual({ elementId: "R-f1", port: "b" });

    const body = fittingBody(m.head.elements, transition);
    const length = body.lengthMm ?? 0;
    expect(length).toBeGreaterThan(0);
    // Its body runs from the elbow's face, 15 in. up the leg, for its own length.
    expect(along(body.faces.a!.center, corner, north)).toBeCloseTo(elbowReach, 3);
    expect(along(body.faces.b!.center, corner, north)).toBeCloseTo(elbowReach + length, 3);
    for (const r of body.tubes[0]!.rings) expect(along(r.center, corner, north)).toBeGreaterThanOrEqual(elbowReach - 0.5);
    // The 8 in. duct starts where the transition ends.
    const leg = straightPiece(m.head.elements, m.seg("R-s2"));
    expect(leg.start.y - corner.y).toBeCloseTo(elbowReach + length, 3);
    expect(leg.cutStart).toBeCloseTo(elbowReach + length, 3);
  });

  it("keeps the transition clear of the elbow on a rectangular duct with two corners", () => {
    // The scenario of stretch.test.ts "resizes a whole selection in one atomic edit".
    const m = model();
    const TRUNK = { shape: "rect" as const, width: 14 * IN, height: 10 * IN };
    m.ok({ type: "route_run", idPrefix: "L", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }, { x: 40 * FT, y: 20 * FT }] });
    m.ok({ type: "resize_stretch", idPrefix: "rs", segmentIds: ["L-s1", "L-s2"], size: { shape: "rect", width: 18 * IN, height: 10 * IN } });
    expect(validateModel(m.head)).toEqual([]);

    const transition = m.fitting("rs-f1");
    const near = transition.ports.find((p) => p.link?.elementId.startsWith("L-f"))!;
    const elbow = m.fitting(near.link!.elementId);
    const out = transition.ports.find((p) => p !== near)!.direction;
    const elbowReach = fittingBody(m.head.elements, elbow).takeoffs[near.link!.port] ?? 0;
    expect(elbowReach).toBeGreaterThan(0);
    const body = fittingBody(m.head.elements, transition);
    for (const r of body.tubes[0]!.rings) expect(along(r.center, elbow.position, out)).toBeGreaterThanOrEqual(elbowReach - 0.5);
    // The duct on the transition's far side starts past both.
    const farLink = transition.ports.find((p) => p !== near)!.link!;
    const seg = m.seg(farLink.elementId);
    const cut = farLink.port === "start" || farLink.port === "end" ? straightPiece(m.head.elements, seg)[farLink.port === "start" ? "cutStart" : "cutEnd"] : 0;
    expect(cut).toBeCloseTo(elbowReach + (body.lengthMm ?? 0), 3);
  });

  it("counts the elbows' reach and the transitions when checking room on a short leg", () => {
    // A 10 in. duct with a leg between two corners; resize that leg alone to 8 in.
    const leg = (lengthMm: number) => {
      const m = model();
      m.ok({ type: "route_run", idPrefix: "Z", levelId: "lvl-1", domain: "duct", size: ROUND10, elevationMm: 10 * FT, system: SA, points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: lengthMm }, { x: 40 * FT, y: lengthMm }] });
      return { m, r: m.run({ type: "resize_stretch", idPrefix: "rs", segmentIds: ["Z-s2"], size: ROUND8 }) };
    };
    // 36 in.: each end takes 15 in. (381 mm) of elbow and a 50 mm transition, leaving 52.4 mm of straight 8 in. duct.
    const fits = leg(36 * IN);
    expect(fits.r.ok).toBe(true);
    expect(validateModel(fits.m.head)).toEqual([]);
    const piece = straightPiece(fits.m.head.elements, fits.m.seg("Z-s2"));
    expect(piece.cutStart).toBeCloseTo(15 * IN + 50, 3);
    expect(piece.cutEnd).toBeCloseTo(15 * IN + 50, 3);
    expect(piece.lengthMm).toBeCloseTo(36 * IN - 2 * (15 * IN + 50), 3);
    // 32 in.: 30 in. of elbows leave room for the old size but not for two 50 mm transitions as well.
    const tight = leg(32 * IN);
    expect(tight.r.ok).toBe(false);
    if (!tight.r.ok) {
      expect(tight.r.error.code).toBe("min_straight_length");
      expect(tight.r.error.message).toMatch(/fittings at its ends need/);
    }
  });
});
