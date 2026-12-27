import type { Vec2 } from "@permitzip/bim-kernel";
import type { BeamBody, FrameSupportColumn } from "./frame";
import { memberMaterial } from "./member-material";
import { chainsCoexist, CONTACT_MM, extendChain, momentsOf, NEAR_MISS_MM, PLATE_REACH_MM, PLATE_THICKEST_MM, type StructureModel, type SupportChain } from "./support-chain";

/** One stud's part of a beam end's load; the parts of an end add up to 1. */
export interface ColumnShare {
  readonly id: string;
  readonly share: number;
}

type LevelBody = BeamBody & { readonly widthMm: number; readonly depthMm: number; readonly dropMm: number };

/** A stud that carries the plate, `x` along it. */
interface Stud {
  readonly id: string;
  readonly x: number;
  readonly chain: SupportChain;
}

/** Half a column's smaller plan size, mm: as far as it reaches along a plate however it is turned. */
function halfSizeMm(model: StructureModel, c: FrameSupportColumn): number {
  const el = model.elements[c.id];
  return el?.kind === "column" && el.size ? Math.min(el.size.x, el.size.y, 2 * c.radiusMm) / 2 : c.radiusMm;
}

/** Two ends this close in height are level, mm. */
const LEVEL_MM = 1;

const isLevel = (b: BeamBody): b is LevelBody => b.widthMm !== null && b.depthMm !== null && b.dropMm !== null && Math.abs(b.startZMm - b.endZMm) <= LEVEL_MM;

function isPlate(model: StructureModel, b: BeamBody): b is LevelBody {
  const el = model.elements[b.id];
  if (!el || !isLevel(b) || b.depthMm > PLATE_THICKEST_MM || b.depthMm >= b.widthMm) return false;
  const { material, family } = memberMaterial(model, el);
  return family === "timber" || material === "unstated";
}

/**
 * A stud directly under the end takes the whole reaction. Otherwise, return
 * the two studs that share a beam end resting on a wood plate between them, as the plate would share it as a simple span:
 * the nearer stud takes more. Null when a stud is missing on either side within `PLATE_REACH_MM`, when another beam (a
 * header) carries the plate first, or when a stud right under the end stops short of the plate, which is a gap to close.
 * "ambiguous" when more than one stud is equally near at the same bearing station.
 * "differs" when one phase or structure has one pair and another has a different one: the end has one load to give.
 *
 * `at` is the end in plan, `run` the way the beam goes, `halfMm` half its width, and `chain` the beam's own. It says
 * nothing of whether the plate can span there. Walls aren't read: the load path carries nothing into one.
 */
export function plateShares(
  model: StructureModel, plate: BeamBody, at: Vec2, run: Vec2, halfMm: number, chain: SupportChain,
  beams: readonly BeamBody[], columns: readonly FrameSupportColumn[],
): readonly [ColumnShare] | readonly [ColumnShare, ColumnShare] | "differs" | "ambiguous" | null {
  const length = Math.hypot(plate.end.x - plate.start.x, plate.end.y - plate.start.y);
  if (!(length > 0) || !isPlate(model, plate)) return null;
  const u = { x: (plate.end.x - plate.start.x) / length, y: (plate.end.y - plate.start.y) / length };
  // Measured from the plate's start: station along it, and off to its side.
  const station = (p: Vec2) => (p.x - plate.start.x) * u.x + (p.y - plate.start.y) * u.y;
  const offset = (p: Vec2) => (p.y - plate.start.y) * u.x - (p.x - plate.start.x) * u.y;
  // A beam lying along the plate rests on more than its end.
  if (Math.abs(run.x * u.y - run.y * u.x) < 0.5) return null;
  const s = Math.min(length, Math.max(0, station(at)));

  const studs: Stud[] = [];
  const others: { readonly span: readonly [number, number]; readonly chain: SupportChain }[] = [];
  const short: SupportChain[] = [];
  const seen = new Set<string>();
  const walk = (on: LevelBody, above: SupportChain): void => {
    const here = extendChain(model, on.id, above);
    if (!here || seen.has(`${on.id}|${here.key}`)) return;
    seen.add(`${on.id}|${here.key}`);
    const underside = on.startZMm - on.dropMm;
    const [a, b] = [station(on.start), station(on.end)];
    const [from, to, side] = [Math.min(a, b), Math.max(a, b), offset(on.start)];
    let platedBelow = false;
    for (const next of beams) {
      if (next.id === on.id || !isLevel(next)) continue;
      const joined = extendChain(model, next.id, here);
      if (!joined) continue;
      const top = next.startZMm - next.dropMm + next.depthMm;
      if (Math.abs(top - underside) > CONTACT_MM) continue;
      const [c, d, e, f] = [station(next.start), station(next.end), offset(next.start), offset(next.end)];
      const reach = (on.widthMm + next.widthMm) / 2;
      let span: readonly [number, number];
      if (Math.abs(e - f) < 0.02 * Math.abs(d - c)) {
        if (Math.abs((e + f) / 2 - side) >= reach) continue;
        span = [Math.max(from, Math.min(c, d)), Math.min(to, Math.max(c, d))];
        if (span[1] <= span[0]) continue;
        if (isPlate(model, next)) {
          if (span[0] <= s && span[1] >= s) platedBelow = true;
          walk(next, here);
          continue;
        }
      } else {
        // It crosses under: where its line meets the plate's, if it comes that far.
        const t = (side - e) / (f - e);
        const beyond = reach / Math.abs(f - e);
        const meets = c + (d - c) * Math.min(1, Math.max(0, t));
        if (t < -beyond || t > 1 + beyond || meets < from - next.widthMm / 2 || meets > to + next.widthMm / 2) continue;
        span = [meets - next.widthMm / 2, meets + next.widthMm / 2];
      }
      others.push({ span, chain: joined });
    }
    for (const c of columns) {
      const x = station(c.position);
      const half = halfSizeMm(model, c);
      // It must stand under the plate itself, not just past its end.
      if (Math.abs(offset(c.position) - side) > on.widthMm / 2 || x + half <= from || x - half >= to) continue;
      const joined = c.baseZMm < underside && c.topZMm >= underside - NEAR_MISS_MM ? extendChain(model, c.id, here) : null;
      if (!joined) continue;
      if (c.topZMm >= underside - CONTACT_MM) studs.push({ id: c.id, x, chain: joined });
      else if (!platedBelow && Math.abs(x - s) <= halfMm + c.radiusMm) short.push(joined);
    }
  };
  walk(plate, chain);

  const root = extendChain(model, plate.id, chain);
  if (!root) return null;
  // Station projections in mm can differ by roundoff on a rotated plate.
  const sameStation = (x: number, y: number) => Math.abs(x - y) <= 1e-6;
  let centred: Stud | null = null;
  let pair: readonly [Stud, Stud] | null = null;
  for (const stands of momentsOf(model, root, [...studs, ...others].map((x) => x.chain).concat(short))) {
    if (short.some(stands)) continue;
    const here = studs.filter((c) => stands(c.chain));
    const onAxis = here.filter((c) => sameStation(c.x, s));
    const direct = onAxis[0];
    if (direct) {
      if (others.some((o) => stands(o.chain) && o.span[0] <= s && o.span[1] >= s)) continue;
      if (onAxis.some((c) => c.id !== direct.id)) return "ambiguous";
      if (pair || (centred && centred.id !== direct.id)) return "differs";
      centred = direct;
      continue;
    }
    const left = here.filter((c) => c.x < s && c.x >= s - PLATE_REACH_MM);
    const right = here.filter((c) => c.x > s && c.x <= s + PLATE_REACH_MM);
    const pairs = left.flatMap((a) => right.filter((b) => chainsCoexist(model, a.chain, b.chain)).map((b) => [a, b] as const)).sort((p, q) => p[1].x - p[0].x - (q[1].x - q[0].x));
    const nearest = pairs[0];
    if (!nearest || others.some((o) => stands(o.chain) && o.span[1] > nearest[0].x && o.span[0] < nearest[1].x)) continue;
    if (centred) return "differs";
    const group = nearest[0].chain.group || nearest[1].chain.group;
    if (pairs.some((p) => p.some((c) => c.chain.group && group && c.chain.group !== group))) return "differs";
    // Tied stations give no basis for picking one stud by insertion order.
    // Reaching the same two studs through two plates is still one pair.
    const span = nearest[1].x - nearest[0].x;
    if (pairs.some(([a, b]) => sameStation(b.x - a.x, span) &&
        (a.id !== nearest[0].id || b.id !== nearest[1].id))) return "ambiguous";
    if (pair && (pair[0].id !== nearest[0].id || pair[1].id !== nearest[1].id)) return "differs";
    pair = nearest;
  }
  if (centred) return [{ id: centred.id, share: 1 }];
  if (!pair) return null;
  const [a, b] = pair;
  const share = (s - a.x) / (b.x - a.x);
  return [{ id: a.id, share: 1 - share }, { id: b.id, share }];
}
