// SPDX-License-Identifier: Apache-2.0

// EnergyPlus 26.1 fuel names shared by monthly meter requests and CSV imports.
// Natural gas has its own summary subtotal. District steam is purchased heat.
export const NON_GAS_FUELS = [
  "Propane", "Diesel", "Gasoline", "Coal", "FuelOilNo1", "FuelOilNo2", "OtherFuel1", "OtherFuel2",
] as const;
