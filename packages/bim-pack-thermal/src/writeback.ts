// SPDX-License-Identifier: Apache-2.0

import {
  asElementId,
  canonicalJson,
  isKnownLoadService,
  setBagChannel,
  type Command,
  type ElementId,
  type LoadPointElement,
  type LoadService,
  type LoadSource,
  type ModelState,
  type QuantityBag,
  type TypedCustomChannel,
} from "@permitzip/bim-kernel";
import { convert, measure } from "@permitzip/bim-units";
import type { ThermalSolveResult, ThermalSpaceLoadResult } from "./solver/types";

/**
 * Deterministic `load_point` writeback for calculated thermal loads
 * (permitzip/mutinybim#306).
 *
 * Emits kernel `create_load` / `edit_load_point` commands anchored to each
 * solved space (`basis: "calc"`, `source: { kind: "calc", ref: "thermal:<engine>:<fingerprint>" }`)
 * carrying typed unit-checked HVAC load channels (`hvac.cooling_sensible`,
 * `hvac.cooling_latent`, `hvac.cooling_total`, `hvac.heating_total`,
 * `hvac.supply_airflow`) plus standard `cfm` on the `QuantityBag`.
 */

export const THERMAL_WRITEBACK_CHANNELS = {
  coolingSensible: { name: "hvac.cooling_sensible", kind: "thermal_power", unit: "W", add: "sum" },
  coolingLatent: { name: "hvac.cooling_latent", kind: "thermal_power", unit: "W", add: "sum" },
  coolingTotal: { name: "hvac.cooling_total", kind: "thermal_power", unit: "W", add: "sum" },
  heatingTotal: { name: "hvac.heating_total", kind: "thermal_power", unit: "W", add: "sum" },
  supplyAirflow: { name: "hvac.supply_airflow", kind: "flow_air", unit: "m3/s", add: "sum" },
} as const satisfies Readonly<Record<string, TypedCustomChannel>>;

export type ThermalWritebackChannelKey = keyof typeof THERMAL_WRITEBACK_CHANNELS;

export interface ThermalWritebackOptions {
  /** Override the load service written to each load point (defaults to `"heat_gain"` when registered, else omitted). */
  readonly service?: LoadService;
  /** Override the deterministic load_point id prefix (default `"lp:thermal:"`). */
  readonly idPrefix?: string;
}

/** Deterministic `load_point` id for a space's calculated thermal loads. */
export function thermalLoadPointId(spaceId: ElementId, idPrefix = "lp:thermal:"): ElementId {
  return asElementId(`${idPrefix}${spaceId}`);
}

function round2(v: number): number {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function clampCustomValue(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-1_000_000, Math.min(1_000_000, v));
}

function buildThermalQuantityBag(space: ThermalSpaceLoadResult): QuantityBag {
  let bag: QuantityBag = {};
  const cfm = round2(Math.max(0, convert(space.supplyAirflowM3PerS, "m3/s", "cfm")));
  if (cfm > 0) bag = { ...bag, cfm: Math.min(1_000_000, cfm) };

  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.coolingSensible, measure("thermal_power", clampCustomValue(space.coolingSensibleW), "W"));
  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.coolingLatent, measure("thermal_power", clampCustomValue(space.coolingLatentW), "W"));
  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.coolingTotal, measure("thermal_power", clampCustomValue(space.coolingTotalW), "W"));
  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.heatingTotal, measure("thermal_power", clampCustomValue(space.heatingTotalW), "W"));
  bag = setBagChannel(bag, THERMAL_WRITEBACK_CHANNELS.supplyAirflow, measure("flow_air", Math.max(0, space.supplyAirflowM3PerS), "m3/s"));
  return bag;
}

function buildThermalSource(result: ThermalSolveResult): LoadSource {
  const rawRef = `thermal:${result.engine}:${result.inputFingerprint}`;
  return {
    kind: "calc",
    ref: rawRef.length <= 200 ? rawRef : rawRef.slice(0, 200),
  };
}

function buildSpaceMark(model: ModelState, spaceId: ElementId): string {
  const el = model.elements[spaceId];
  const raw = el?.kind === "space" && el.number ? `TH-${el.number}` : `TH-${spaceId}`;
  return raw.trim().slice(0, 40);
}

function buildSpaceNote(space: ThermalSpaceLoadResult): string {
  const raw = `Peak cooling (${space.peakCoolingConditionId}): ${Math.round(space.coolingTotalW)} W; heating (${space.peakHeatingConditionId}): ${Math.round(space.heatingTotalW)} W`;
  return raw.slice(0, 200);
}

function sameWritebackState(
  existing: LoadPointElement,
  nextValues: QuantityBag,
  nextSource: LoadSource,
  nextMark: string,
  nextNote: string,
  nextService: LoadService | undefined,
): boolean {
  if (existing.basis !== "calc") return false;
  if (existing.mark !== nextMark) return false;
  if (existing.note !== nextNote) return false;
  if (nextService !== undefined && existing.service !== nextService) return false;
  if (existing.source?.kind !== nextSource.kind || existing.source?.ref !== nextSource.ref) return false;
  return canonicalJson(existing.values) === canonicalJson(nextValues);
}

/**
 * Build deterministic MutinyBIM kernel commands (`create_load` for new space
 * load points, `edit_load_point` for updated existing ones) to write calculated
 * thermal loads back onto each space in `model`.
 *
 * Idempotent: re-running with unchanged results emits zero commands so
 * `edit_load_point` never trips its no-op refusal.
 */
export function buildThermalLoadWritebackCommands(
  model: ModelState,
  result: ThermalSolveResult,
  opts: ThermalWritebackOptions = {},
): readonly Command[] {
  if (result.status !== "succeeded" || result.spaces.length === 0) return [];

  const idPrefix = opts.idPrefix ?? "lp:thermal:";
  const service: LoadService | undefined =
    opts.service !== undefined ? opts.service : isKnownLoadService("heat_gain") ? "heat_gain" : undefined;
  const source = buildThermalSource(result);

  const sortedSpaces = [...result.spaces].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0));

  type CreateLoadEntry = Extract<Command, { readonly type: "create_load" }>["loads"][number];
  const toCreate: CreateLoadEntry[] = [];
  const edits: Command[] = [];

  for (const space of sortedSpaces) {
    const spaceEl = model.elements[space.spaceId];
    if (spaceEl?.kind !== "space") continue;

    const loadId = thermalLoadPointId(space.spaceId, idPrefix);
    const values = buildThermalQuantityBag(space);
    const mark = buildSpaceMark(model, space.spaceId);
    const note = buildSpaceNote(space);
    const existing = model.elements[loadId];

    if (existing?.kind === "load_point") {
      if (sameWritebackState(existing, values, source, mark, note, service)) continue;
      edits.push({
        type: "edit_load_point",
        loadId,
        values,
        basis: "calc",
        source,
        mark,
        note,
        ...(service !== undefined ? { service } : {}),
      });
    } else if (!existing) {
      toCreate.push({
        id: loadId,
        anchor: { kind: "space", id: space.spaceId },
        values,
        basis: "calc",
        source,
        mark,
        note,
        ...(service !== undefined ? { service } : {}),
      });
    }
  }

  const commands: Command[] = [];
  if (toCreate.length > 0) {
    commands.push({
      type: "create_load",
      loads: toCreate,
    });
  }
  commands.push(...edits);
  return commands;
}
