import type { TypedCustomChannel } from "@permitzip/bim-kernel";

/**
 * Canonical typed thermal load channels stored in `QuantityBag.custom` on
 * calculated HVAC `load_point` records (`basis: "calc"`). All channels use
 * `@permitzip/bim-units` kind `"thermal_power"` so scripts, calc sheets, and
 * schedules convert seamlessly between Btu/h, MBH, tons, and W/kW.
 */
export const THERMAL_LOAD_CHANNELS = {
  coolingSensible: { name: "cooling_sensible", kind: "thermal_power", unit: "Btu/h", add: "sum" },
  coolingLatent: { name: "cooling_latent", kind: "thermal_power", unit: "Btu/h", add: "sum" },
  coolingTotal: { name: "cooling_total", kind: "thermal_power", unit: "Btu/h", add: "sum" },
  heatingTotal: { name: "heating_total", kind: "thermal_power", unit: "Btu/h", add: "sum" },
} as const satisfies Readonly<Record<string, TypedCustomChannel>>;

export type ThermalLoadChannelKey = keyof typeof THERMAL_LOAD_CHANNELS;
