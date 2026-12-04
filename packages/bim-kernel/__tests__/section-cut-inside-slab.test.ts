/**
 * @jest-environment node
 *
 * A section drew a cut slab only when its cut line crossed the slab's outline
 * an even number of times at clean points. A cut line drawn inside the floor
 * (it starts or ends over the slab, as most building sections do) crossed the
 * outline once or not at all, and the slab was left out with no message. A cut
 * line through a corner of the outline hit two edges at one point and drew a
 * slab of no width.
 *
 * Fails on the old drawing: "inside", "starts inside" and "ends inside" draw
 * no slab, and the corner cases draw one of zero width.
 */
import { DEFAULT_SETTINGS, buildViewScene, segmentSpansInOutline, type ModelState, type Primitive, type Vec2 } from "../src";
import { Log } from "./a13a-fixtures";

const SCALE = 96;
const THICKNESS = 200;
const SQUARE: Vec2[] = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }];

/** Widths, in model mm along the cut, of the slab shading a section draws for one slab and one cut line. */
function slabWidths(outline: readonly Vec2[], start: Vec2, end: Vec2): number[] {
  const m = new Log({ modelId: "section-slab", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "level-1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_element", elementId: "slab", levelId: "level-1", kind: "slab", placement: { kind: "area", outline: [...outline] }, size: { thicknessMm: THICKNESS } });
  m.ok({ type: "create_view", viewId: "sec", name: "Section", viewType: "section", props: { scale: SCALE, section: { start, end, direction: 1, depthMm: 3000 } } });
  const cuts = buildViewScene(m.head, "sec").scene.primitives.filter((p): p is Extract<Primitive, { kind: "fill" }> => p.kind === "fill" && p.grey > 0 && p.grey < 1);
  return cuts
    .map((f) => {
      const xs = f.points.map((q) => q.x);
      return Math.round((Math.max(...xs) - Math.min(...xs)) * SCALE);
    })
    .sort((a, b) => a - b);
}

const along = (y: number, x0: number, x1: number): [Vec2, Vec2] => [{ x: x0, y }, { x: x1, y }];

describe("a section draws the slab for the stretch of the cut line that is over it", () => {
  it("a cut line past both edges draws the slab's full width", () => {
    expect(slabWidths(SQUARE, ...along(5000, -1000, 11000))).toEqual([10000]);
  });

  it("a cut line wholly inside the slab draws the slab for its own length", () => {
    expect(slabWidths(SQUARE, ...along(5000, 2000, 8000))).toEqual([6000]);
  });

  it("a cut line that starts or ends inside the slab draws from that end to the edge", () => {
    expect(slabWidths(SQUARE, ...along(5000, 2000, 11000))).toEqual([8000]);
    expect(slabWidths(SQUARE, ...along(5000, -1000, 8000))).toEqual([8000]);
  });

  it("a cut line through corners of the outline draws the slab between them", () => {
    const diamond = [{ x: 5000, y: 0 }, { x: 10000, y: 5000 }, { x: 5000, y: 10000 }, { x: 0, y: 5000 }];
    expect(slabWidths(diamond, ...along(5000, -1000, 11000))).toEqual([10000]);
    // A point that sits on a straight edge is a corner too.
    expect(slabWidths([...SQUARE, { x: 0, y: 5000 }], ...along(5000, -1000, 11000))).toEqual([10000]);
  });

  it("a cut line across a notch draws the slab on each side of it", () => {
    const notched = [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 6000, y: 10000 }, { x: 6000, y: 4000 }, { x: 4000, y: 4000 }, { x: 4000, y: 10000 }, { x: 0, y: 10000 }];
    expect(slabWidths(notched, ...along(7000, 1000, 11000))).toEqual([3000, 4000]);
  });

  it("a cut line that misses the slab, or only touches a corner, draws none", () => {
    expect(slabWidths(SQUARE, ...along(12000, -1000, 11000))).toEqual([]);
    expect(slabWidths(SQUARE, ...along(5000, 11000, 15000))).toEqual([]);
    expect(slabWidths([{ x: 5000, y: 0 }, { x: 10000, y: 5000 }, { x: 5000, y: 10000 }, { x: 0, y: 5000 }], ...along(10000, 0, 10000))).toEqual([]);
  });
});

describe("segmentSpansInOutline", () => {
  it("gives distances from the segment's start, trimmed to the segment", () => {
    expect(segmentSpansInOutline(SQUARE, { x: -1000, y: 5000 }, { x: 11000, y: 5000 })).toEqual([[1000, 11000]]);
    expect(segmentSpansInOutline(SQUARE, { x: 2000, y: 5000 }, { x: 8000, y: 5000 })).toEqual([[0, 6000]]);
    expect(segmentSpansInOutline(SQUARE, { x: 8000, y: 5000 }, { x: 2000, y: 5000 })).toEqual([[0, 6000]]);
    expect(segmentSpansInOutline(SQUARE, { x: 5000, y: 2000 }, { x: 5000, y: 20000 })).toEqual([[0, 8000]]);
  });

  it("gives nothing for a segment of no length or an outline of fewer than three points", () => {
    expect(segmentSpansInOutline(SQUARE, { x: 5000, y: 5000 }, { x: 5000, y: 5000 })).toEqual([]);
    expect(segmentSpansInOutline(SQUARE.slice(0, 2), { x: -1000, y: 5000 }, { x: 11000, y: 5000 })).toEqual([]);
  });
});
