import { convert, findUnit, fromSI, measure, toSI, unitAllowed, type Kind, type Measure, type UnitCode } from "@permitzip/bim-units";
import type { CustomQuantity, QuantityBag } from "./index";

/**
 * Typed unit-checked helpers over `QuantityBag.custom`: any add-on can store
 * and aggregate discipline-specific measures (thermal loads, structural
 * forces, illuminance targets) on a `load_point` without modifying frozen
 * `LEGACY_QUANTITY_KEYS` or breaking stored-model goldens.
 */

export interface TypedCustomChannel {
  /** Case-insensitive key stored in `CustomQuantity.name` (<= 40 chars). */
  readonly name: string;
  /** `@permitzip/bim-units` kind enforced on reads and writes. */
  readonly kind: Kind;
  /** Canonical unit code written to `CustomQuantity.unit` (<= 16 chars). */
  readonly unit: UnitCode;
  /** Aggregation rule written to `CustomQuantity.add`. */
  readonly add: "sum" | "max" | "none";
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

/**
 * Returns a copy of `bag` with custom entry `name` set to `value` converted
 * into `unit`. Throws if `unit` does not match `value.kind` or `name` is blank.
 */
export function setBagMeasure(
  bag: QuantityBag | undefined,
  name: string,
  value: Measure,
  unit: UnitCode,
  add: "sum" | "max" | "none" = "sum",
): QuantityBag {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 40) {
    throw new Error(`Custom quantity name "${name}" must be 1–40 characters.`);
  }
  if (!unitAllowed(value.kind, unit)) {
    throw new Error(`Unit "${unit}" is not allowed for kind "${value.kind}".`);
  }
  const numeric = round6(fromSI(value.value, unit));
  const entry: CustomQuantity = { name: trimmed, unit, value: numeric, add };
  const existing = bag?.custom ?? [];
  const lower = trimmed.toLowerCase();
  const nextCustom: CustomQuantity[] = [];
  let replaced = false;
  for (const c of existing) {
    if (c.name.toLowerCase() === lower) {
      if (!replaced) {
        nextCustom.push(entry);
        replaced = true;
      }
    } else {
      nextCustom.push(c);
    }
  }
  if (!replaced) nextCustom.push(entry);
  return { ...(bag ?? {}), custom: nextCustom };
}

/**
 * Reads a named custom entry from `bag` as a typed `Measure` of `kind`.
 * Returns `null` when the entry is absent or its stored unit cannot be
 * interpreted as `kind`.
 */
export function bagMeasure(bag: QuantityBag | undefined, name: string, kind: Kind): Measure | null {
  const custom = bag?.custom;
  if (!custom || custom.length === 0) return null;
  const lower = name.trim().toLowerCase();
  const hit = custom.find((c) => c.name.toLowerCase() === lower);
  if (!hit || !Number.isFinite(hit.value)) return null;
  const unit = findUnit(hit.unit, kind);
  if (!unit || !unitAllowed(kind, unit)) return null;
  return { kind, value: toSI(hit.value, unit) };
}

/**
 * Aggregates a named custom channel across multiple `QuantityBag`s in coherent
 * SI, respecting `mode` (`"sum"` or `"max"`). Returns `null` when none of the
 * bags carries a valid entry of `kind`.
 */
export function aggregateBagMeasures(
  bags: Iterable<QuantityBag | undefined>,
  name: string,
  kind: Kind,
  mode: "sum" | "max" = "sum",
): Measure | null {
  let found = false;
  let acc = 0;
  for (const bag of bags) {
    const m = bagMeasure(bag, name, kind);
    if (!m) continue;
    if (!found) {
      acc = m.value;
      found = true;
    } else {
      acc = mode === "max" ? Math.max(acc, m.value) : acc + m.value;
    }
  }
  return found ? { kind, value: acc } : null;
}

/**
 * Convenience: write a typed `Measure` using a `TypedCustomChannel` descriptor.
 */
export function setBagChannel(bag: QuantityBag | undefined, channel: TypedCustomChannel, value: Measure): QuantityBag {
  if (value.kind !== channel.kind) {
    throw new Error(`Channel "${channel.name}" expects kind "${channel.kind}", got "${value.kind}".`);
  }
  return setBagMeasure(bag, channel.name, value, channel.unit, channel.add);
}

/**
 * Convenience: read a `TypedCustomChannel` from `bag` as a typed `Measure`.
 */
export function bagChannel(bag: QuantityBag | undefined, channel: TypedCustomChannel): Measure | null {
  return bagMeasure(bag, channel.name, channel.kind);
}

/**
 * Convenience: create a `Measure` from a numeric value in `channel.unit`, or
 * convert a `Measure` directly into `channel.unit`.
 */
export function channelMeasure(channel: TypedCustomChannel, value: number, unit: UnitCode = channel.unit): Measure {
  return measure(channel.kind, value, unit);
}

export function channelValueIn(bag: QuantityBag | undefined, channel: TypedCustomChannel, unit: UnitCode = channel.unit): number | null {
  const m = bagChannel(bag, channel);
  if (!m) return null;
  const inChannelUnit = fromSI(m.value, channel.unit);
  return unit === channel.unit ? inChannelUnit : convert(inChannelUnit, channel.unit, unit);
}
