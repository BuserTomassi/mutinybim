// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import type { CalcIssue, CalcValue } from "../aci-concrete";
import { woodBeamInputSchema, type WoodBeamParsed, type WoodBeamResult } from "../wood-beam";
import { runWoodBeam, WOOD_BEAM_NOT_CHECKED } from "../wood-beam-calc";
import { ndsBasisSchema, ndsRuleFor } from "./nds-edition";

/**
 * `struct.wood_floor_member`: one member of a wood floor (a joist, tail
 * joist, trimmer, header or girder piece) checked as a simply supported
 * rectangular beam with struct.wood_beam, under the project's NDS Code of
 * Record.
 *
 * The floor framing gives the geometry (span between bearing centres, plies,
 * dressed size, bearing length). The engineer states the loads on the member
 * in plf with where they come from, the five design values and their source,
 * how the compression edge is held, and the deflection limits. Nothing is
 * defaulted from a code table. The run is refused unless the stated NDS
 * edition is one this calc implements (2018).
 *
 * Not designed: I-joists and other engineered products whose capacities
 * come from their maker, rims and bands, blocking, posts (use a column
 * check), continuous or cantilevered members, hangers and connections,
 * floor vibration.
 */

export const WOOD_FLOOR_MEMBER_CALC_ID = "struct.wood_floor_member";
export const WOOD_FLOOR_MEMBER_VERSION = "1.0.0";
export const FLOOR_DESIGN_ROLES = ["joist", "tail_joist", "trimmer", "header", "girder"] as const;

export const WOOD_FLOOR_MEMBER_NOT_CHECKED =
  "Not checked: I-joists and other proprietary products (their capacities come from the maker's evaluation report), rims, bands and blocking, posts, continuous or cantilevered members, joist hangers and other connections, notches and holes, floor vibration, concentrated loads from walls above unless stated, load combinations beyond dead plus one live load and dead alone.";

const FLOOR_ONLY = ["nds", "member_key", "role", "load_source", "stated_bearing_at"] as const;

/** The geometry fields the floor framing gives: a design must carry the framing's own values. */
export const FLOOR_GEOMETRY_KEYS = ["span_ft", "plies", "thickness_in", "depth_in", "bearing_length_in", "stated_bearing_at"] as const;

const head = z.object({
  nds: ndsBasisSchema,
  member_key: z.string({ error: "State member_key: the floor framing member this design is for" }).trim().min(1).max(120),
  role: z.enum(FLOOR_DESIGN_ROLES, { error: `State role: one of ${FLOOR_DESIGN_ROLES.join(", ")}` }),
  load_source: z.string({ error: "State load_source: where the dead and live loads come from (the load, tributary width and the document)" }).trim().min(3).max(300),
  /** The ends whose bearing length the framing doesn't give, so the engineer's stated length is used there. */
  stated_bearing_at: z.string().trim().min(1).max(300).optional(),
});

function splitInput(v: Record<string, unknown>): { readonly head: Record<string, unknown>; readonly beam: Record<string, unknown> } {
  const h: Record<string, unknown> = {};
  const beam: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    if ((FLOOR_ONLY as readonly string[]).includes(k)) h[k] = x;
    else beam[k] = x;
  }
  return { head: h, beam };
}

export const floorMemberInputSchema = z.record(z.string(), z.unknown()).superRefine((v, ctx) => {
  const { head: h, beam } = splitInput(v);
  const a = head.safeParse(h);
  if (!a.success) for (const issue of a.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  const b = woodBeamInputSchema.safeParse(beam);
  if (!b.success) for (const issue of b.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
});
export type FloorMemberInput = z.input<typeof floorMemberInputSchema>;

export type FloorMemberDesign =
  | { readonly ok: true; readonly role: (typeof FLOOR_DESIGN_ROLES)[number]; readonly memberKey: string; readonly loadSource: string; readonly statedBearingAt: string | null; readonly nds: { readonly edition: string; readonly source: string }; readonly beam: WoodBeamParsed; readonly output: CalcOutput<WoodBeamResult> }
  | { readonly ok: false; readonly missing: readonly string[] };

/** Run a floor member design on its input; refused in words when anything is missing or the NDS edition is not implemented. */
export function designFloorMember(raw: unknown): FloorMemberDesign {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, missing: ["The input must be an object."] };
  const { head: h, beam } = splitInput({ ...raw });
  const a = head.safeParse(h);
  const b = woodBeamInputSchema.safeParse(beam);
  const missing = [...(a.success ? [] : a.error.issues), ...(b.success ? [] : b.error.issues)].map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
  if (!a.success || !b.success) return { ok: false, missing };
  const rule = ndsRuleFor(a.data.nds, WOOD_FLOOR_MEMBER_CALC_ID);
  if (!rule.ok) return { ok: false, missing: [`nds: ${rule.reason}`] };
  return { ok: true, role: a.data.role, memberKey: a.data.member_key, loadSource: a.data.load_source, statedBearingAt: a.data.stated_bearing_at ?? null, nds: { edition: rule.edition, source: rule.source }, beam: b.data, output: runWoodBeam(b.data) };
}

/** Whether every check the design lists is within its limit. */
export function floorMemberPasses(d: Extract<FloorMemberDesign, { ok: true }>): boolean {
  const passes = d.output.values.find((x) => x.key === "passes");
  return passes?.value === true;
}

type Citation = CalcValue["cite"][number];
const ndsCite = (n: { readonly edition: string; readonly source: string }): Citation => ({ source: "design_criteria", code: "NDS Code of Record", edition: n.edition, clause: "stated", detail: n.source.slice(0, 300), text: `NDS ${n.edition} Code of Record: ${n.source.slice(0, 300)}` });
const stated = (code: string, detail: string): Citation => ({ source: "design_criteria", code, edition: null, clause: "stated", detail, text: `${code}: ${detail}` });

export const WOOD_FLOOR_MEMBER_REVIEW =
  "A design aid, not a finding of NDS compliance. It checks one floor member as a simply supported beam to the 2018 NDS, and only what it lists: compare the loads, the design values and every result with the project's own calculations before relying on it. It runs only when the input names NDS 2018 as the project's Code of Record, with its source.";

export function runFloorMember(raw: unknown): CalcOutput<WoodBeamResult | null> {
  const d = designFloorMember(raw);
  if (!d.ok) {
    return {
      values: [{ key: "passes", label: "Every check listed is within its limit", value: false, unit: null, cite: [] }, { key: "status", label: "Design status", value: "incomplete", unit: null, cite: [] }],
      steps: [],
      issues: [{ severity: "info", message: WOOD_FLOOR_MEMBER_REVIEW, cite: [] }, ...d.missing.map((m): CalcIssue => ({ severity: "error", message: m, cite: [] }))],
      detail: null,
    };
  }
  const o = d.output;
  const extra: CalcValue[] = [
    // The status is the passes value in words: the same checks, the same citations.
    { key: "status", label: "Design status", value: floorMemberPasses(d) ? "passes" : "fails", unit: null, cite: o.values.find((x) => x.key === "passes")?.cite ?? [ndsCite(d.nds)] },
    { key: "nds_edition", label: "NDS edition (the project's Code of Record)", value: d.nds.edition, unit: null, cite: [ndsCite(d.nds)] },
    { key: "member", label: "Floor framing member", value: `${d.memberKey} (${d.role.replace("_", " ")})`, unit: null, cite: [stated("Floor framing", "geometry from the derived floor framing")] },
    { key: "load_source", label: "Load source", value: d.loadSource, unit: null, cite: [stated("Stated loads", d.loadSource)] },
    ...(d.statedBearingAt ? [{ key: "stated_bearing_at", label: "Bearing length stated by the engineer at", value: d.statedBearingAt, unit: null, cite: [stated("Stated bearing", d.statedBearingAt)] }] : []),
  ];
  return {
    values: [...extra, ...o.values.filter((x) => x.key !== "status")],
    steps: o.steps,
    issues: [{ severity: "info", message: WOOD_FLOOR_MEMBER_REVIEW, cite: [] }, { severity: "info", message: WOOD_FLOOR_MEMBER_NOT_CHECKED, cite: [] }, ...o.issues.filter((x) => x.message !== WOOD_BEAM_NOT_CHECKED)],
    detail: o.detail,
  };
}

export const WOOD_FLOOR_MEMBER_EXAMPLE: Record<string, unknown> = {
  nds: { edition: "2018", source_reference: "SAMPLE: the project's NDS Code of Record, for the worked example" },
  member_key: "J1:wW>G1",
  role: "joist",
  load_source: "SAMPLE: 10 psf dead and 40 psf live over a 16 in. tributary width",
  material: "sawn_lumber",
  thickness_in: 1.5,
  depth_in: 9.25,
  plies: 1,
  span_ft: 7.771,
  dead_plf: 13.33,
  live_plf: 53.33,
  fb_psi: 900,
  fv_psi: 180,
  fc_perp_psi: 625,
  e_psi: 1_600_000,
  emin_psi: 580_000,
  design_value_source: "SAMPLE numbers, not a real species or grade",
  size_factor: 1.1,
  repetitive_member: true,
  compression_edge: "continuously_braced",
  bearing_length_in: 4,
  live_deflection_limit: 360,
  total_deflection_limit: 240,
};

export const WOOD_FLOOR_MEMBER_CALC = defineCalc({
  id: WOOD_FLOOR_MEMBER_CALC_ID,
  version: WOOD_FLOOR_MEMBER_VERSION,
  domain: "struct",
  title: "Wood floor member (NDS 2018 ASD)",
  summary:
    "One member of a wood floor (joist, tail joist, trimmer, header or girder piece) as a simply supported rectangular beam with struct.wood_beam: bending with beam stability, shear, bearing and deflection. The floor framing gives the geometry; the engineer states the loads and their source, the design values and their source, and the limits. Runs only under a confirmed NDS 2018 Code of Record. I-joists and other proprietary products are not designed here. A design aid, not a finding of NDS compliance.",
  codeFamily: null,
  needsModel: false,
  input: floorMemberInputSchema,
  example: WOOD_FLOOR_MEMBER_EXAMPLE,
  run: (input) => runFloorMember(input),
});
