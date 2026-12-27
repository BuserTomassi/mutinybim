// SPDX-License-Identifier: Apache-2.0
import type { DetailLevel } from "../part-model/schema";
import type { ModelState, PartInstance } from "../types";
import type { WorldMesh } from "./mesh-projection";
import { FaceIndex, atDrawingScale, planProjector, projectSolid, splitHidden } from "./projection";
import type { LineFn } from "./runs";
import { elementSolid } from "./solids";

interface PlanEdges {
  readonly indices: WeakRef<WorldMesh["indices"]>;
  readonly edges: WeakRef<WorldMesh["edges"]>;
  readonly positions: Float64Array;
  readonly minEdgeMm: number | undefined;
  readonly lines: Float64Array;
}

// Only the most recent model. Keep at most 8 MiB of coordinates and 512
// entries, without keeping any model, part or source mesh alive.
const MAX_COORDS = 1024 * 1024;
const MAX_ENTRIES = 512;
interface PlanCache {
  readonly elements: WeakRef<ModelState["elements"]>;
  readonly byPart: WeakMap<PartInstance, PlanEdges>;
  count: number;
  left: number;
}

let recent: PlanCache | undefined;

function cacheFor(elements: ModelState["elements"]): PlanCache {
  if (recent?.elements.deref() !== elements) recent = { elements: new WeakRef(elements), byPart: new WeakMap(), count: 0, left: MAX_COORDS };
  return recent;
}

function samePositions(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** Only the edges visible against the part's own mesh. The caller still draws
 * them against other objects, at the new crop, rotation, scale and pen. */
export function drawPartModelPlan(model: ModelState, part: PartInstance, line: LineFn, detail: DetailLevel, scale: number): void {
  const solid = elementSolid(model, part, 0, "display", undefined, detail);
  if (!solid?.mesh) return;
  const projector = atDrawingScale(planProjector(false), scale, detail);
  const { positions, indices, edges } = solid.mesh;
  // A curb, intake or other added piece can hide an edge even on the same mesh.
  const alone = solid.pieces.length === 0 && !solid.divided;
  const cache = alone ? cacheFor(model.elements) : undefined;
  const known = cache?.byPart.get(part);
  // As in meshEdges, index buffers and their edge tables are immutable.
  // Check every transformed coordinate too, including height and mount.
  if (known && known.minEdgeMm === projector.minEdgeMm && known.indices.deref() === indices && known.edges.deref() === edges && samePositions(known.positions, positions)) {
    const xy = known.lines;
    for (let i = 0; i < xy.length; i += 4) line({ x: xy[i] as number, y: xy[i + 1] as number }, { x: xy[i + 2] as number, y: xy[i + 3] as number }, "medium");
    return;
  }

  const projected = projectSolid(solid, projector);
  if (projected.faces.length === 0) return;
  const index = new FaceIndex();
  for (const f of projected.faces) index.add(f);
  let coords: number[] | undefined = cache && cache.count < MAX_ENTRIES && positions.length < cache.left ? [] : undefined;
  for (const e of projected.edges) {
    for (const [a, b] of splitHidden(e.a, e.b, index, undefined, undefined, projector.minEdgeMm).visible) {
      if (coords && cache && coords.length + 4 + positions.length > cache.left) coords = undefined;
      coords?.push(a.u, a.v, b.u, b.v);
      line({ x: a.u, y: a.v }, { x: b.u, y: b.v }, "medium");
    }
  }
  if (coords && cache && coords.length + positions.length <= cache.left && cache.count < MAX_ENTRIES) {
    cache.byPart.set(part, { indices: new WeakRef(indices), edges: new WeakRef(edges), positions: positions.slice(), minEdgeMm: projector.minEdgeMm, lines: new Float64Array(coords) });
    // Count writes, including replacements after a change in detail.
    cache.count++;
    cache.left -= coords.length + positions.length;
  }
}
