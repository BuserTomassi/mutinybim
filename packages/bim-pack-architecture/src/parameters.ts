import type { PackParameterSet } from "@permitzip/bim-pack/runtime";

/** Room bounding is the kernel's own parameter (`room_bounding`, beside the bounding point): a wall type sets it under that key. */
export { ROOM_BOUNDING_INSTANCE_KEY as ROOM_BOUNDING_KEY } from "@permitzip/bim-pack/runtime";

/**
 * Type parameters for walls, doors, windows, floors and ceilings. Set on the
 * element type (an instance's own value wins); each maps to its IFC4 common
 * property set by name. Ratings that the AEC library already defines (a
 * wall's `arch.fire_resistance`, a door's `arch.fire_rating`) are read, not
 * redefined. Enumerated values are IFC schema identifiers.
 */

export const SMOKE_BARRIER_KEY = "architecture.smoke_barrier";
export const DOOR_OPERATION_KEY = "architecture.door_operation";
export const DOOR_SWING_KEY = "architecture.door_swing";
export const DOOR_HANDING_KEY = "architecture.door_handing";
export const WINDOW_PARTITIONING_KEY = "architecture.window_partitioning";

const WALL_FUNCTIONS = ["STANDARD", "PARTITIONING", "PLUMBINGWALL", "SHEAR", "PARAPET", "CURTAIN", "MOVABLE", "SOLIDWALL", "ELEMENTEDWALL", "POLYGONAL", "RETAININGWALL", "WAVEWALL", "USERDEFINED", "NOTDEFINED"];
const ROOF_FORMS = ["FLAT", "SHED", "GABLE", "HIP"];
const STAIR_FORMS = ["STRAIGHT", "L_SHAPE", "U_SHAPE"];
const STAIR_TURNS = ["LEFT", "RIGHT"];
export const RAILING_STYLES = ["GLASS", "PICKET", "CABLE", "HORIZONTAL_BAR", "SOLID"] as const;
export const DOOR_OPERATIONS = [
  "SINGLE_SWING_LEFT",
  "SINGLE_SWING_RIGHT",
  "DOUBLE_DOOR_SINGLE_SWING",
  "DOUBLE_SWING_LEFT",
  "DOUBLE_SWING_RIGHT",
  "DOUBLE_DOOR_DOUBLE_SWING",
  "SLIDING_TO_LEFT",
  "SLIDING_TO_RIGHT",
  "DOUBLE_DOOR_SLIDING",
  "FOLDING_TO_LEFT",
  "FOLDING_TO_RIGHT",
  "DOUBLE_DOOR_FOLDING",
  "REVOLVING",
  "ROLLINGUP",
  "SWING_FIXED_LEFT",
  "SWING_FIXED_RIGHT",
  "USERDEFINED",
  "NOTDEFINED",
] as const;
export const DOOR_SWING_DIRECTIONS = ["INWARD", "OUTWARD"] as const;
export const DOOR_HANDINGS = ["LH", "RH", "LHR", "RHR"] as const;
export const WINDOW_PARTITIONING = ["SINGLE_PANEL", "DOUBLE_PANEL_VERTICAL", "DOUBLE_PANEL_HORIZONTAL", "TRIPLE_PANEL_VERTICAL", "TRIPLE_PANEL_HORIZONTAL", "TRIPLE_PANEL_BOTTOM", "TRIPLE_PANEL_TOP", "TRIPLE_PANEL_LEFT", "TRIPLE_PANEL_RIGHT", "USERDEFINED", "NOTDEFINED"] as const;
const SLAB_FUNCTIONS = ["FLOOR", "ROOF", "LANDING", "BASESLAB", "USERDEFINED", "NOTDEFINED"];

const OWN_PSET = "MutinyBIM_Architecture";

export const ARCHITECTURE_PARAMETER_SET: PackParameterSet = {
  id: "architecture.types",
  label: "Architecture types",
  parameters: [
    { key: "architecture.wall_function", label: "Wall function", classes: ["arch.wall"], valueType: "choice", choices: WALL_FUNCTIONS, group: "Identity", description: "What the wall is for (a plumbing wall, a shear wall); its IFC wall type.", ifc: { pset: OWN_PSET, property: "WallFunction" } },
    { key: "architecture.total_thickness", label: "Total thickness", classes: ["arch.wall"], valueType: "quantity", kind: "length", unit: "mm", group: "Dimensions", description: "The type's thickness, from its layers when it has them.", ifc: { qto: "Qto_WallBaseQuantities", quantity: "Width" } },
    { key: "architecture.is_external", label: "External", classes: ["arch.wall", "arch.door", "arch.window", "arch.slab"], valueType: "boolean", group: "Identity", ifc: { pset: "Pset_WallCommon", property: "IsExternal" } },
    { key: "architecture.load_bearing", label: "Load bearing", classes: ["arch.wall", "arch.slab"], valueType: "boolean", group: "Identity", ifc: { pset: "Pset_WallCommon", property: "LoadBearing" } },
    { key: "architecture.acoustic_rating", label: "Acoustic rating", classes: ["arch.wall", "arch.door", "arch.window", "arch.ceiling"], valueType: "text", group: "Ratings", description: "A sound class (STC 50).", ifc: { pset: "Pset_WallCommon", property: "AcousticRating" } },
    { key: SMOKE_BARRIER_KEY, label: "Smoke barrier", classes: ["arch.wall", "arch.door"], valueType: "boolean", group: "Ratings", ifc: { pset: OWN_PSET, property: "SmokeBarrier" } },
    { key: DOOR_OPERATION_KEY, label: "Operation", classes: ["arch.door"], valueType: "choice", choices: [...DOOR_OPERATIONS], group: "Identity", description: "IFC4 door operation type (single/double swing, double-acting, sliding, folding, overhead rolling, revolving, or swing-with-fixed-panel).", ifc: { pset: OWN_PSET, property: "OperationType" } },
    { key: DOOR_SWING_KEY, label: "Swing direction", classes: ["arch.door"], valueType: "choice", choices: [...DOOR_SWING_DIRECTIONS], group: "Identity", description: "Which side of the host wall the door opens toward (INWARD = wall left face +1, OUTWARD = wall right face -1; overridden by explicit host.side).", ifc: { pset: OWN_PSET, property: "SwingDirection" } },
    { key: DOOR_HANDING_KEY, label: "Handing", classes: ["arch.door"], valueType: "choice", choices: [...DOOR_HANDINGS], group: "Identity", description: "Standard hardware handing (LH, RH, LHR, RHR); defaults hinge and swing side when operation/side are unset.", ifc: { pset: OWN_PSET, property: "Handing" } },
    { key: "architecture.frame_depth", label: "Frame depth", classes: ["arch.door", "arch.window"], valueType: "quantity", kind: "length", unit: "mm", group: "Dimensions", description: "How deep the frame is across the wall; blank: as deep as the wall." },
    { key: WINDOW_PARTITIONING_KEY, label: "Partitioning", classes: ["arch.window"], valueType: "choice", choices: [...WINDOW_PARTITIONING], group: "Identity", ifc: { pset: OWN_PSET, property: "PartitioningType" } },
    { key: "architecture.slab_function", label: "Floor function", classes: ["arch.slab"], valueType: "choice", choices: SLAB_FUNCTIONS, group: "Identity", description: "A floor, a roof, a landing or a base slab; its IFC slab type.", ifc: { pset: OWN_PSET, property: "SlabFunction" } },
    { key: "architecture.roof_form", label: "Roof form", classes: ["arch.roof"], valueType: "choice", choices: ROOF_FORMS, group: "Identity", description: "Flat, single-slope shed, pitched gable, or four-slope hip roof.", ifc: { pset: OWN_PSET, property: "RoofForm" } },
    { key: "architecture.stair_form", label: "Stair form", classes: ["arch.stair"], valueType: "choice", choices: STAIR_FORMS, group: "Identity", description: "Straight run, 90° L-shape quarter-turn with landing, or 180° U-shape switchback with mid-landing.", ifc: { pset: OWN_PSET, property: "StairForm" } },
    { key: "architecture.stair_turn", label: "Stair turn direction", classes: ["arch.stair"], valueType: "choice", choices: STAIR_TURNS, group: "Identity", description: "Turn direction at the mid-landing when climbing (left or right).", ifc: { pset: OWN_PSET, property: "StairTurn" } },
    { key: "architecture.railing_style", label: "Railing style", classes: ["arch.railing"], valueType: "choice", choices: [...RAILING_STYLES], group: "Identity", description: "Guardrail infill assembly: tempered glass panel, vertical pickets, horizontal tensioned cables, horizontal bars, or solid knee-wall guard.", ifc: { pset: OWN_PSET, property: "RailingStyle" } },
    { key: "architecture.railing_height_mm", label: "Guard height", classes: ["arch.railing"], valueType: "quantity", kind: "length", unit: "mm", group: "Dimensions", description: "Top rail height above finished floor (IBC 1015.3 commercial minimum: 42\" / 1067 mm; residential / handrail: 36\" / 914 mm).", ifc: { pset: "Pset_RailingCommon", property: "Height" } },
    { key: "architecture.post_spacing_mm", label: "Post spacing", classes: ["arch.railing"], valueType: "quantity", kind: "length", unit: "mm", group: "Dimensions", description: "Maximum on-center spacing between structural railing posts (default 5'-0\" / 1524 mm).", ifc: { pset: OWN_PSET, property: "PostSpacing" } },
    { key: "architecture.baluster_spacing_mm", label: "Baluster / cable spacing", classes: ["arch.railing"], valueType: "quantity", kind: "length", unit: "mm", group: "Dimensions", description: "On-center spacing between vertical pickets or horizontal cables (<= 4\" / 102 mm clear per IBC 1015.4 sphere rule).", ifc: { pset: OWN_PSET, property: "BalusterSpacing" } },
    { key: "architecture.rail_handrail", label: "Secondary handrail", classes: ["arch.railing"], valueType: "boolean", group: "Identity", description: "Include an ADA graspable secondary handrail mounted at 36\" (914 mm) along the interior face.", ifc: { pset: OWN_PSET, property: "SecondaryHandrail" } },
    { key: "architecture.thermal_transmittance", label: "Thermal transmittance (U-value)", classes: ["arch.wall", "arch.door", "arch.window", "arch.slab", "arch.roof"], valueType: "quantity", kind: "thermal_transmittance", unit: "W/m2.K", group: "Envelope", description: "Overall U-value for building envelope heat-loss calculations, formatted in Btu/(h·ft²·°F) or W/(m²·K) by the active unit profile.", ifc: { pset: "Pset_WallCommon", property: "ThermalTransmittance" } },
    { key: "architecture.r_value", label: "Thermal resistance (R-value)", classes: ["arch.wall", "arch.slab", "arch.roof", "arch.ceiling"], valueType: "quantity", kind: "thermal_resistance_area", unit: "m2.K/W", group: "Envelope", description: "Assembly thermal insulance (R-value), formatted in h·ft²·°F/Btu or m²·K/W by the active unit profile.", ifc: { pset: OWN_PSET, property: "RValue" } },
    { key: "architecture.shgc", label: "Solar heat gain (SHGC)", classes: ["arch.window", "arch.door"], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Envelope", description: "Solar heat gain coefficient in (0, 1] for glazing assemblies.", ifc: { pset: "Pset_GlazingProperties", property: "SolarHeatGainTransmittance" } },
  ],
};
