import type { Steps } from "../steps";
import type { ResolvedBody } from "./resolve";

/** Points of a part that go with one of its bodies, as drawn (every joint at 0), in the part's frame: x, y, z of each, millimetres. */
export interface BodyPoints {
  readonly body: string;
  readonly positions: ArrayLike<number>;
}

/** Ways a body's own down can come to point, x, y, z of each: any way round its middle from front to back, and a little to each side. */
const DOWNWARD = Float64Array.from([-0.35, 0, 0.35].flatMap((side) => Array.from({ length: 19 }, (_, i) => {
  const pitch = ((i * 10 - 90) * Math.PI) / 180;
  return [Math.sin(pitch) * Math.cos(side), Math.sin(side), -Math.cos(pitch) * Math.cos(side)];
}).flat()));
/** What starts higher than this share of the part never comes to stand on the ground. */
const LOW = 0.4;
/** A figure is moved no further than this, millimetres, so a hop stays a hop. */
const MOST = 80;
/** This many points are looked at in one step. */
const AT_ONCE = 2000;

/**
 * Keeps whatever a part stands on at the height it was drawn at, however its
 * joints turn: the lower foot of a walk, a paw, a wheel. It knows no foot, only
 * which points of each body can come to be the lowest. A pose costs a few
 * products for each of them.
 */
export class AvatarFooting {
  private constructor(private readonly soles: ReadonlyMap<string, Float64Array>, private readonly base: number) {}

  /** Look for what it can stand on: one pass over the points, once for a type, in small steps. */
  static *steps(parts: readonly BodyPoints[]): Steps<AvatarFooting> {
    const lows = new Map<string, number>();
    let [base, top] = [Infinity, -Infinity];
    for (const { body, positions } of parts) {
      let low = lows.get(body) ?? Infinity;
      for (let i = 2; i < positions.length; i += 3) {
        const z = positions[i] ?? 0;
        if (z < low) low = z;
        if (z > top) top = z;
      }
      lows.set(body, low);
      base = Math.min(base, low);
    }
    const found = new Map<string, { readonly most: Float64Array; readonly at: Float64Array }>();
    const ways = DOWNWARD.length / 3;
    let looked = 0;
    for (const { body, positions } of parts) {
      if ((lows.get(body) ?? Infinity) > base + (top - base) * LOW) continue;
      const one = found.get(body) ?? { most: new Float64Array(ways).fill(-Infinity), at: new Float64Array(ways * 3) };
      found.set(body, one);
      for (let i = 0; i + 2 < positions.length; i += 3) {
        const x = positions[i] ?? 0, y = positions[i + 1] ?? 0, z = positions[i + 2] ?? 0;
        for (let k = 0; k < ways; k++) {
          const far = x * (DOWNWARD[k * 3] ?? 0) + y * (DOWNWARD[k * 3 + 1] ?? 0) + z * (DOWNWARD[k * 3 + 2] ?? 0);
          if (far <= (one.most[k] ?? 0)) continue;
          one.most[k] = far;
          one.at[k * 3] = x;
          one.at[k * 3 + 1] = y;
          one.at[k * 3 + 2] = z;
        }
        if (++looked % AT_ONCE === 0) yield;
      }
    }
    const soles = new Map<string, Float64Array>();
    for (const [body, { at }] of found) {
      const points = new Map<string, readonly number[]>();
      for (let k = 0; k < at.length; k += 3) {
        const point = Array.from(at.subarray(k, k + 3));
        points.set(point.join(), point);
      }
      soles.set(body, Float64Array.from([...points.values()].flat()));
    }
    return new AvatarFooting(soles, base);
  }

  /** How far to move the whole part up, millimetres, less than zero for down, so its lowest point is where it was drawn. */
  lift(posed: readonly Pick<ResolvedBody, "id" | "transform">[]): number {
    let lowest = Infinity;
    for (const { id, transform: m } of posed) {
      const points = this.soles.get(id);
      if (!points) continue;
      for (let i = 0; i + 2 < points.length; i += 3) {
        lowest = Math.min(lowest, (m[2] ?? 0) * (points[i] ?? 0) + (m[6] ?? 0) * (points[i + 1] ?? 0) + (m[10] ?? 0) * (points[i + 2] ?? 0) + (m[14] ?? 0));
      }
    }
    return lowest === Infinity ? 0 : Math.min(MOST, Math.max(-MOST, this.base - lowest));
  }
}
