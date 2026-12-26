// SPDX-License-Identifier: Apache-2.0
import { lengthText, quantityText, unitSystemOf, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { STRUCTURAL_LOADING_STANDARD_KEY } from "../governing-loading-standard";
import type { BlockDependencyDef } from "@permitzip/bim-pack/runtime";
import type { CalcSheetBuildRequest, CalcSheetSpec, CalcSheetTemplateRow } from "@permitzip/bim-kernel/calc-sheets";
import { printableCalcText } from "../calc-words";
import { LB_N } from "./lateral-demand";
import { lateralSystemOf, type ChordPath, type LateralSystemRead } from "./lateral-from-model";
import { isLateralSystem } from "./lateral-settings";

/**
 * `struct.lateral_schedule` as a live block about a lateral system: its
 * calculation report and schedules. The basis and the code of record; the
 * stated story forces; each diaphragm's distribution, unit shear and chord
 * force; each line's force by case; the shear wall schedule (segments,
 * lengths, aspect ratios, unit shears, hold-down forces, the stated
 * capacities and their ratios); the hold-down and chord path schedule; the
 * collectors; torsion; the foundation reactions; equilibrium; the findings.
 * Geometry, demand and capacity are separate tables. Worked out on every read.
 */

export const LATERAL_SHEET_ID = "struct.lateral_schedule";
const ROWS = 60;


function toText(c: ChordPath): string {
  return c.to.kind === "missing" ? `NOTHING (${c.to.why})` : c.to.kind === "through_wall" ? `through wall ${c.to.id} (post + tie needed)` : c.to.kind === "segment" ? `segment ${c.to.id} below` : `footing ${c.to.id}`;
}

export function lateralReportSections(read: LateralSystemRead, units: UnitSystem) {
  const f = (n: number) => quantityText(units, "force", n);
  const v = (nPerMm: number) => quantityText(units, "line_load", nPerMm * 1000);
  const caseIds = read.cases.map((c) => c.id);
  const maxOf = (xs: readonly number[]) => (xs.length ? Math.max(...xs) : 0);
  const demandOf = (segmentId: string, kind: "wind" | "seismic") => read.demands.filter((d) => d.segmentId === segmentId && read.cases.find((c) => c.id === d.caseId)?.kind === kind);
  const cap = (what: string, subject: string, kind: string) => read.capacity.find((c) => c.what === what && c.subject === subject && c.kind === kind);
  const capText = (c: ReturnType<typeof cap>) => (!c ? "-" : c.status === "refused" ? "not compared" : c.status === "not_stated" ? "not stated" : `${c.capacity} ${c.unit} (${(c.ratio ?? 0).toFixed(2)}${c.status === "over" ? " OVER" : ""})`);
  // The greatest of each over the cases, and where the chord goes first (every case takes the same path).
  const chordRows = new Map<string, { from: string; tension: number; compression: number; dead: number; first: ChordPath }>();
  for (const c of read.chords) {
    const had = chordRows.get(c.from);
    if (!had) chordRows.set(c.from, { from: c.from, tension: c.tension, compression: c.compression, dead: c.vertical.dead, first: c });
    else { had.tension = Math.max(had.tension, c.tension); had.compression = Math.max(had.compression, c.compression); }
  }
  return [
    { title: "Basis (stated, not computed)", headers: ["Item", "Value", "Source"], rows: [
      ["Force basis", read.settings.basis ? read.settings.basis.basis.toUpperCase() : "NOT STATED", read.settings.basis ? printableCalcText(read.settings.basis.source) : "-"],
      ["Loading standard", read.codeOfRecord.ok ? "ASCE 7 recorded" : "NOT CONFIRMED", printableCalcText(read.codeOfRecord.text)],
      ["Dead load factor (overturning)", read.settings.options.deadFactor ? String(read.settings.options.deadFactor.factor) : "none: no dead load resists", read.settings.options.deadFactor ? printableCalcText(read.settings.options.deadFactor.source) : "-"],
      ["Hold-down offset from segment end", read.settings.options.holdDownOffsetIn ? lengthText(read.settings.options.holdDownOffsetIn.in * 25.4, units) : "0 (at the end)", read.settings.options.holdDownOffsetIn ? printableCalcText(read.settings.options.holdDownOffsetIn.source) : "-"],
      ["Collector factor", read.settings.options.collectorFactor ? String(read.settings.options.collectorFactor.factor) : "1 (unamplified)", read.settings.options.collectorFactor ? printableCalcText(read.settings.options.collectorFactor.source) : "-"],
    ] },
    { title: "Stated story forces", headers: ["Diaphragm", "Direction", "Wind", "Seismic", "Source"], rows: read.settings.diaphragms.flatMap((d) => (["x", "y"] as const).map((dir) => [d.id, dir, d.forces[dir]?.wind ? `${d.forces[dir]?.wind?.lb} lb` : "not stated", d.forces[dir]?.seismic ? `${d.forces[dir]?.seismic?.lb} lb` : "not stated", printableCalcText([d.forces[dir]?.wind?.source, d.forces[dir]?.seismic?.source].filter(Boolean).join("; ") || "-")])) },
    { title: "Diaphragms (geometry and demand)", headers: ["Diaphragm", "Distribution", "Area", "Greatest unit shear", "Greatest chord force (span)"], rows: read.diaphragms.map((d) => {
      const sp = read.spans.filter((s) => s.diaphragmId === d.id).sort((a, b) => b.chord - a.chord)[0];
      const us = maxOf(read.lineResults.filter((r) => read.lines.find((l) => l.id === r.lineId)?.diaphragmId === d.id).map((r) => r.diaphragmShear));
      return [d.id, d.distribution, quantityText(units, "area", d.areaMm2 / 1e6), v(us), sp ? `${f(sp.chord)} (${sp.from ?? "edge"} to ${sp.to ?? "edge"}, ${sp.caseId})` : "-"];
    }) },
    { title: "Shear wall lines (demand by case)", headers: ["Line", "Dir", "Supports", "Stands on", "Counted length", ...caseIds], rows: read.lines.map((l) => [
      l.id, l.dir, l.diaphragmId, l.standsOn.kind === "diaphragm" ? l.standsOn.id : l.standsOn.kind === "foundation" ? "footings" : l.standsOn.kind === "mixed" ? l.standsOn.on.join(" and ") : "NOTHING", lengthText(l.countedLengthMm, units),
      ...caseIds.map((c) => f(Math.abs(read.lineResults.find((r) => r.lineId === l.id && r.caseId === c)?.force ?? 0))),
    ]) },
    { title: "Shear wall schedule (segments: geometry, demand, stated capacity)", headers: ["Segment", "Type", "Length", "Height", "h/b", "v wind", "Capacity wind", "v seismic", "Capacity seismic", "Hold-down T", "Chord C"], rows: read.segments.slice(0, ROWS).map((s) => {
      const w = demandOf(s.id, "wind");
      const sz = demandOf(s.id, "seismic");
      const all = read.demands.filter((d) => d.segmentId === s.id);
      return [s.id, s.typeId, lengthText(s.lengthMm, units), lengthText(s.heightMm, units), `${s.aspect.toFixed(2)}${s.counted ? "" : " NOT COUNTED"}`,
        w.length ? v(maxOf(w.map((d) => d.unitShear))) : "-", capText(cap("unit_shear", s.id, "wind")),
        sz.length ? v(maxOf(sz.map((d) => d.unitShear))) : "-", capText(cap("unit_shear", s.id, "seismic")),
        s.counted ? f(maxOf(all.map((d) => d.tension))) : "-", s.counted ? f(maxOf(all.map((d) => d.compression))) : "-"];
    }) },
    { title: "Hold-downs and chord paths (greatest over the cases)", headers: ["Chord", "Tension", "Compression", "Dead load in both", "Stated hold-down", "Goes to"], rows: [...chordRows.values()].slice(0, ROWS).map((c) => {
      const seg = c.from.split(":")[0] ?? "";
      return [c.from, f(c.tension), f(c.compression), f(c.dead), capText(cap("hold_down", seg, "any")), printableCalcText(toText(c.first))];
    }) },
    { title: "Collectors and drag struts (greatest over the cases)", headers: ["Line", "Collector force", "At", "Case"], rows: read.lines.map((l) => {
      const rs = read.lineResults.filter((r) => r.lineId === l.id && r.collector);
      const best = rs.sort((a, b) => (b.collector?.force ?? 0) - (a.collector?.force ?? 0))[0];
      return [l.id, best?.collector ? f(best.collector.force) : "not worked out", best?.collector ? lengthText(best.collector.at, units) : "-", best?.caseId ?? "-"];
    }) },
    ...(read.torsion.length ? [{ title: "Rigid diaphragm torsion", headers: ["Diaphragm", "Case", "Centre of rigidity", "Torsion about centroid"], rows: read.torsion.map((t) => [t.diaphragmId, t.caseId, t.rigidity ? `x ${t.rigidity.x === null ? "-" : lengthText(t.rigidity.x, units)}, y ${t.rigidity.y === null ? "-" : lengthText(t.rigidity.y, units)}` : "-", `${Math.round(t.moment / LB_N / 304.8)} lb-ft`]) }] : []),
    { title: "Foundation reactions (factored dead load + lateral; simultaneous each way, uplift negative)", headers: ["Footing", "Case", "Shear x, y (as stated)", "Dead load in it", "Vertical as stated", "Vertical reversed", "Envelope uplift", "Envelope compression"], rows: read.foundations.slice(0, ROWS).map((x) => [x.id, x.caseId, `${f(x.shearX)}, ${f(x.shearY)}`, f(x.vertical.dead), f(x.vertical.asStated), f(x.vertical.reversed), f(x.uplift), f(x.compression)]) },
    { title: "Equilibrium (applied = at footings + reaching nothing)", headers: ["Case", "Applied", "At footings", "Reaching nothing", "Residual", "Net across"], rows: read.equilibrium.map((e) => [e.caseId, f(e.applied), f(e.atFoundations), f(e.unresolved), f(e.residual), f(e.across)]) },
    { title: "Vertical equilibrium (segments' factored dead load = at footings + reaching nothing)", headers: ["Case", "Dead load", "At footings as stated", "At footings reversed", "Reaching nothing", "Residual"], rows: read.equilibrium.map(({ caseId, vertical: e }) => [caseId, f(e.dead), f(e.atFoundations.asStated), f(e.atFoundations.reversed), `${f(e.unresolved.asStated)}, ${f(e.unresolved.reversed)}`, `${f(e.residual.asStated)}, ${f(e.residual.reversed)}`]) },
    { title: "Capacity checks (stated allowables only)", headers: ["Check", "At", "Case", "Demand", "Stated", "Ratio", "Status", "Source"], rows: read.capacity.slice(0, ROWS).map((c) => [c.what.replace("_", " "), c.subject, c.kind, `${Math.round(c.demand)} ${c.unit}`, c.capacity === null ? "-" : `${c.capacity} ${c.unit}`, c.ratio === null ? "-" : c.ratio.toFixed(2), c.status, printableCalcText(c.source ?? "-")]) },
    { title: "Review", headers: ["State"], rows: [[read.review.state === "current" ? `reviewed by ${read.review.by} on ${read.review.date} (${read.review.source})` : read.review.state === "stale" ? `review by ${read.review.by} is STALE: ${read.review.changed.join(", ")} changed` : "not reviewed"]] },
    ...(read.findings.length ? [{ title: "Findings", headers: ["Severity", "Finding"], rows: read.findings.slice(0, 40).map((x) => [x.severity, printableCalcText(x.message)]) }] : []),
  ];
}

/** The report is long: a sheet can place it as two blocks, the walls (method to chord paths) and the reactions (collectors to findings). */
function shownSections<S extends { readonly title: string }>(all: readonly S[], show: unknown): readonly S[] {
  const cut = all.findIndex((s) => s.title.startsWith("Collectors"));
  return show === "walls" ? all.slice(0, cut) : show === "reactions" ? all.slice(cut) : all;
}

export function lateralSheetSpec(model: ModelState, request: CalcSheetBuildRequest): CalcSheetSpec | { readonly refused: string } {
  const el = request.subjectId ? model.elements[request.subjectId] : undefined;
  if (!el || !isLateralSystem(el)) return { refused: "Pick a lateral system for this block." };
  const units = unitSystemOf(model);
  const read = lateralSystemOf(model.elements, el, units);
  if (!read) return { refused: "Pick a lateral system for this block." };
  const state = read.complete ? (read.review.state === "current" ? "complete, reviewed" : "complete, NOT REVIEWED") : "INCOMPLETE OR OVER CAPACITY";
  return {
    template: LATERAL_SHEET_ID,
    title: `Lateral system ${el.id}: ${state}`,
    inputs: [
      { key: "lines", label: "Shear wall lines", unit: "1", bind: { from: "typed", value: read.lines.length }, basis: "engineer-defined" },
      { key: "segments", label: "Counted segments", unit: "1", bind: { from: "typed", value: read.segments.filter((s) => s.counted).length }, basis: "full-height pieces between openings" },
    ],
    lookups: [],
    steps: [],
    checks: [],
    citations: [
      { section: "Stated forces and capacities", note: "Story forces, eccentricities, allowable unit shears, aspect limits, hold-down and anchorage allowables and factors are the engineer's, each with its source. None is computed or looked up; no load combination is formed." },
      { section: "Not for construction", note: "A layout of lateral demands, not a design. Check every force, capacity, connection and detail before relying on it." },
    ],
    sections: shownSections([
      { title: "Method", headers: ["Step", "How"], rows: [
        ["Segments", "Full-height pieces of each listed wall between its openings (segmented method); a piece steeper than its type's stated aspect limit, or with none of it under the diaphragm it holds up, is not counted; one partly past the diaphragm's edge is counted whole and reported. Perforated walls and force transfer around openings are not used."],
        ["Diaphragms", "Flexible: simple spans between each direction's lines, by the lever rule on the net plan area; area past an outer line is an overhang of its end span (that line takes its force and moment, the next line in is relieved, zero moment at the free edge); one line in a direction holds only load centred on it. Rigid: one body on line springs as stiff as their counted length, with torsion from the load's offset and any stated accidental eccentricity, both ways."],
        ["Lines", "A line's force is shared by its counted segments by length; a segment standing on a listed floor puts its shear on that floor where the line is, and elsewhere on the footing under it (split by length where it is over both)."],
        ["Overturning", printableCalcText(`About the inset chords (e in from each end, arm d = b − 2e): the factored dead load f·D is shared by the two chords about its centroid, and the overturning adds V·h/d to one and takes it off the other. T is the greatest net uplift and C the greatest net compression, in that one condition: not the greatest compression with full gravity load. D is the stated wall weight and the gravity transfer's dead load leaving the wall within the segment, each load once: one a counted segment above has taken comes down in its chords. Each case is taken as stated and reversed; chords stack down onto segment ends within 150 mm, else need a post and tie, else reach a footing or nothing, and a footing's reaction is the signed sum of every chord on it at once.`)],
        ["Collectors", "The line's force comes in evenly over the diaphragm along it and goes out over its segments; the greatest difference is the collector force (times the stated factor)."],
      ] },
      ...lateralReportSections(read, units),
    ], request.options?.show),
    result: { key: "segments", label: "Counted shear wall segments (a lateral layout, not a design)" },
  };
}

export const LATERAL_SHEET: CalcSheetTemplateRow = {
  id: LATERAL_SHEET_ID,
  label: "Lateral system: shear wall schedule and calculation report (not a design)",
  discipline: "structure",
  subjectKinds: ["component"],
  build: (model, request) => lateralSheetSpec(model, request),
};

/** The schedule follows the diaphragms, walls, openings, footings and gravity transfer it reads. */
export const LATERAL_BLOCK_DEPENDENCY: BlockDependencyDef = {
  id: LATERAL_SHEET_ID,
  collect(elements, id, out) {
    const el = elements[id];
    if (!el || !isLateralSystem(el)) return false;
    out.add(el.id);
    for (const dep of lateralSystemOf(elements, el)?.dependsOn ?? []) if (elements[dep]) out.add(elements[dep].id);
    return true;
  },
  // A wall or footing put under a chord, a member the gravity transfer now carries, or a new ASCE 7 record: what the read finds by place or by key.
  couldRead(elements, id, candidate) {
    const el = elements[id];
    if (!el || !isLateralSystem(el)) return false;
    return candidate.kind === "wall" || candidate.kind === "component" || (candidate.kind === "determination" && candidate.determination.key === STRUCTURAL_LOADING_STANDARD_KEY);
  },
};
