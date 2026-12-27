// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, levelElevationOf, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the P-106 vent risers.
const X0 = 270_000;
const Y0 = 281_000;

export const VENT_OPEN_ENDS_SYSTEM = "sys-p119-vent";
export const VENT_OPEN_ENDS_DRAIN_SYSTEM = "sys-p119-drain";
/** Goes up through the roof. */
export const VENT_END_THROUGH = "p119-vent-a";
/** Ends open between the ceiling and the roof. */
export const VENT_END_ATTIC = "p119-vent-b";
/** Ends open in the room, under the ceiling. */
export const VENT_END_ROOM = "p119-vent-c";
/** Ends in the same attic with a cap, for a later floor. */
export const VENT_END_CAPPED = "p119-vent-d";
export const VENT_OPEN_ENDS_SHEET = "sheet-p119";
export const VENT_OPEN_ENDS_ELEVATION = "view-p119-vent-ends";

const VENT = { id: VENT_OPEN_ENDS_SYSTEM, kind: "vent" as const, name: "Vent ends demo" };
const DRAIN = { id: VENT_OPEN_ENDS_DRAIN_SYSTEM, kind: "sanitary" as const, name: "Vent ends demo drain" };
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const CEILING_FT = 9;
const ROOF_BASE_FT = 13;
const ROOF_THICKNESS_MM = 200;
/** Each vent: its id, its station along the drain, the height it ends at, whether it is capped, and its label on the sheet. */
const VENTS: readonly { readonly id: string; readonly x: number; readonly topFt: number; readonly capped?: true; readonly label: string }[] = [
  { id: VENT_END_THROUGH, x: 2, topFt: 15, label: "A: THROUGH ROOF" },
  { id: VENT_END_ATTIC, x: 6, topFt: 11, label: "B: OPEN IN ATTIC" },
  { id: VENT_END_ROOM, x: 10, topFt: 8, label: "C: OPEN IN ROOM" },
  { id: VENT_END_CAPPED, x: 14, topFt: 11, capped: true, label: "D: CAPPED" },
];
const cover = [pt(X0, Y0 - 3 * FT), pt(X0 + 16 * FT, Y0 - 3 * FT), pt(X0 + 16 * FT, Y0 + 3 * FT), pt(X0, Y0 + 3 * FT)];

/**
 * P-119: four 3" vents off one drain, under one ceiling and one roof. A goes
 * through the roof. B ends open in the attic and C in the room below, and the
 * vent-roof-review check reports both. D ends in the attic with a cap and is
 * left alone. Synthetic, on its own systems, far outside the campus and hidden
 * in every other view.
 */
export function showcaseVentOpenEndRuns(): readonly Command[] {
  return [
    { type: "create_element", elementId: "p119-roof", levelId: "L1", kind: "architecture.roof", placement: { kind: "area", outline: cover }, size: { thicknessMm: ROOF_THICKNESS_MM }, values: { "architecture.base_offset_mm": Math.round(ROOF_BASE_FT * FT) } },
    { type: "create_ceiling", ceilings: [{ ceilingId: "p119-ceiling", levelId: "L1", outline: cover, heightMm: Math.round(CEILING_FT * FT) }] },
    { type: "route_run", idPrefix: "p119-drain", levelId: "L1", domain: "pipe", size: pvc(4), system: DRAIN, elevationMm: Math.round(-1 * FT), slopeInPerFt: 0.25, flow: "with_points", points: [pt(X0, Y0), pt(X0 + 16 * FT, Y0)] },
    ...VENTS.map((v): Command => ({
      type: "route_run", idPrefix: v.id, levelId: "L1", domain: "pipe", size: pvc(3), system: VENT, elevationMm: Math.round(v.topFt * FT),
      from: { kind: "run_branch", segmentId: "p119-drain-s1", face: "top" },
      points: [pt(X0 + v.x * FT, Y0), { ...pt(X0 + v.x * FT, Y0), elevationMm: Math.round(v.topFt * FT) }],
      ...(v.capped ? { capEnd: true } : {}),
    })),
  ];
}

/** The sheet, its elevation and its note, with every piece kept to that view. Run after `showcaseVentOpenEndRuns`. */
export function showcaseVentOpenEndSheet(model: ModelState): readonly Command[] {
  const groupId = "group-p119-vent-ends";
  const base = levelElevationOf(model.elements, "L1");
  const ids = [
    "p119-roof",
    "p119-ceiling",
    ...elementsOfKind(model.elements, "run_segment").map((el) => el.id),
    ...elementsOfKind(model.elements, "run_fitting").map((el) => el.id),
  ].filter((id) => id.startsWith("p119-"));
  return [
    { type: "create_group", groupId, name: "P-119 Vent Ends", description: "Four vents under one ceiling and one roof; shown only on P-119.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view",
      viewId: VENT_OPEN_ENDS_ELEVATION,
      name: "Vents under a ceiling and a roof, looking north",
      viewType: "elevation",
      crop: { min: pt(FT, base - 3 * FT), max: pt(28 * FT, base + 17 * FT) },
      props: {
        scale: 24,
        discipline: "plumbing",
        groupDisplay: { [groupId]: "show" },
        section: { start: pt(X0 - 3 * FT, Y0 - 4 * FT), end: pt(X0 + 26 * FT, Y0 - 4 * FT), depthMm: Math.round(8 * FT), direction: 1 },
      },
    },
    // Beside each vent's top. The section starts 3 ft west of the drain.
    ...VENTS.map((v): Command => ({
      type: "add_drawing_item", itemId: `tag-${v.id}`, ownerId: VENT_OPEN_ENDS_ELEVATION, shape: "text",
      points: [pt((v.x + 3.3) * FT, base + (v.topFt - 0.7) * FT)], text: v.label, textSize: 2.4,
    })),
    { type: "create_sheet", sheetId: VENT_OPEN_ENDS_SHEET, number: "P-119", name: "VENTS THAT END OPEN BELOW THE ROOF", discipline: "plumbing", group: "Plumbing", sortOrder: 619 },
    { type: "place_viewport", viewportId: "vp-p119-vent-ends", sheetId: VENT_OPEN_ENDS_SHEET, viewId: VENT_OPEN_ENDS_ELEVATION, center: { x: 330, y: 260 }, scale: 24 },
    {
      type: "create_text_note",
      itemId: "note-p119-vent-ends",
      ownerId: VENT_OPEN_ENDS_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: VENTS THAT END OPEN BELOW THE ROOF (ELEVATION BELOW, LEFT TO RIGHT: A, B, C, D)", bold: true }] },
        { runs: [{ text: "Four 3\" PVC vents rise off one 4\" drain, under a ceiling at 9 ft and a flat roof. A goes up through the roof. B ends open in the attic at 11 ft. C ends open in the room at 8 ft. D ends in the attic at 11 ft with a cap, for later use." }] },
        { runs: [{ text: "The vent-roof-review check reports B and C: each vent pipe ends open below the top of the roof modeled over it. It reports nothing for A or D. An air admittance valve, a cap or a connection point on the end also leaves a vent out." }] },
        { runs: [{ text: "Run it: checks.clashes(ctx, { onlyRules: [\"vent-roof-review\"], scope: \"all\" }). It compares heights with the roof drawn in this model. It does not check how far a vent stands above the roof, or its distance from openings." }] },
      ],
    },
  ];
}
