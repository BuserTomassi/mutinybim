import type { BimElement } from "@permitzip/bim-kernel";
import { formatRating, type RatingKindRow } from "@permitzip/bim-kernel/rated-routes";
import { readDurationText } from "@permitzip/bim-units";
import { ACOUSTIC_RATING_KEY, SMOKE_BARRIER_KEY } from "./parameters";
import { valueOf } from "./values";

/**
 * Assembly ratings walls, floors, ceilings and doors carry, read from the
 * element, then its type. Every trade reads them through `ratingOf`.
 */

/** The AEC library's rating parameters (hours on walls and floors, text on doors). */
export const FIRE_RESISTANCE_KEY = "arch.fire_resistance";
export const DOOR_FIRE_RATING_KEY = "arch.fire_rating";

/** "90 min", "1-hour", "3/4 hr", "2" (no unit reads as hours) as hours; null when it doesn't read as a time. */
export function ratingHours(text: string): number | null {
  const read = readDurationText(text);
  if (read.s === "minutes") return read.minutes / 60;
  return read.s === "no_unit" ? read.number : null;
}

export const FIRE_RESISTANCE_RATING: RatingKindRow = {
  id: "fire_resistance",
  label: "Fire resistance",
  unit: "hour",
  levels: [0.5, 0.75, 1, 1.5, 2, 3, 4],
  parameterKeys: [FIRE_RESISTANCE_KEY, DOOR_FIRE_RATING_KEY],
  read(el, elements) {
    const hours = valueOf(el, elements, FIRE_RESISTANCE_KEY);
    if (typeof hours === "number" && Number.isFinite(hours) && hours > 0) return hours;
    const text = valueOf(el, elements, DOOR_FIRE_RATING_KEY);
    const parsed = typeof text === "string" ? ratingHours(text) : null;
    return parsed !== null && parsed > 0 ? parsed : null;
  },
  format: (h) => (h < 1 ? `${Math.round(h * 60)}-minute` : `${h}-hour`),
};

/**
 * The fire rating as a schedule prints it: in the kind's words when it reads as a time ("1-hour"), else the text as
 * typed, so a rating nobody could read never looks like no rating. Text above the top level also prints as typed:
 * "90" stays "90", not "90-hour".
 */
export function fireRatingText(el: BimElement, elements: Readonly<Record<string, BimElement>>): string | null {
  const hours = FIRE_RESISTANCE_RATING.read(el, elements);
  const top = FIRE_RESISTANCE_RATING.levels?.at(-1);
  // A number under the hours key is hours by definition; only typed text can be missing its unit.
  const inHours = hours !== null && valueOf(el, elements, FIRE_RESISTANCE_KEY) === hours;
  if (hours !== null && (inHours || top === undefined || hours <= top)) return formatRating(FIRE_RESISTANCE_RATING, hours);
  const keys = hours === null ? FIRE_RESISTANCE_RATING.parameterKeys : [DOOR_FIRE_RATING_KEY];
  for (const key of keys) {
    const typed = valueOf(el, elements, key);
    if (typeof typed === "string" && typed.trim() !== "") return typed.trim();
  }
  return null;
}

export const SMOKE_BARRIER_RATING: RatingKindRow = {
  id: "smoke_barrier",
  label: "Smoke barrier",
  unit: "",
  parameterKeys: [SMOKE_BARRIER_KEY],
  read(el, elements) {
    const v = valueOf(el, elements, SMOKE_BARRIER_KEY);
    return typeof v === "boolean" ? (v ? 1 : 0) : null;
  },
  format: (v) => (v > 0 ? "Smoke barrier" : "Not a smoke barrier"),
};

/** "STC 50", "stc50", "50" or 50 as a sound transmission class; null for "NR", "No STC" and anything else that isn't one number. */
export function stcClass(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  if (typeof v !== "string") return null;
  const m = /^\s*(?:STC\s*-?\s*)?(\d+(?:\.\d+)?)\s*$/i.exec(v);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Sound rating, read like fire and smoke (the element, then its type), so one type swap shows what it does to each. */
export const ACOUSTIC_RATING: RatingKindRow = {
  id: "acoustic",
  label: "Sound transmission class",
  unit: "STC",
  parameterKeys: [ACOUSTIC_RATING_KEY],
  read: (el, elements) => stcClass(valueOf(el, elements, ACOUSTIC_RATING_KEY)),
  format: (v) => `STC ${v}`,
};

export const ARCHITECTURE_RATINGS: readonly RatingKindRow[] = [FIRE_RESISTANCE_RATING, SMOKE_BARRIER_RATING, ACOUSTIC_RATING];
