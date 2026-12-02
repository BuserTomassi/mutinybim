// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  VIEW_ANALYSIS_OVERLAY_FEATURE,
  bagMeasure,
  elementsOfKind,
  loadAnchorOf,
  peerReads,
  spaceOutlines,
  spacesOfZone,
  type ElementId,
  type ModelState,
  type RunSegment,
  type Space,
  type Vec2,
  type ViewElement,
  type ViewGraphicsContext,
  type ViewGraphicsRow,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { netCfm, pressurizationOf } from "../balance/pressurization";
import { ductPerformance, systemPressure, type SystemPressureReport } from "../routing/pressure";

/**
 * Persisted 2D plan & sheet graphics overlay (`VIEW_GRAPHICS_POINT`) for HVAC
 * thermal load density, space pressurization, duct air velocity, and duct
 * critical-path / Required ESP overlays — rendered natively into view scenes,
 * sheets, and printed PDFs with an embedded engineering color legend.
 */

export const HVAC_PLAN_OVERLAY_MODES = [
  "off",
  "cooling_density",
  "heating_density",
  "pressurization",
  "duct_velocity",
  "duct_critical_path",
] as const;

export type HvacPlanOverlayMode = (typeof HVAC_PLAN_OVERLAY_MODES)[number];

export interface HvacPlanOverlayViewProps {
  readonly mode?: HvacPlanOverlayMode;
  /** Draw the embedded color-scale / critical-path legend inside the viewport (default true). */
  readonly showLegend?: boolean;
  /** Draw numeric space/duct readout badges on the plan (default true). */
  readonly showLabels?: boolean;
}

declare module "@permitzip/bim-kernel" {
  interface ViewGraphicsHints {
    /** Plans: persisted HVAC thermal load density, pressurization, duct velocity, and critical-path color overlay + legend. */
    readonly hvacOverlay?: HvacPlanOverlayViewProps;
  }
}

export const hvacPlanOverlayViewPropsSchema = z
  .object({
    mode: z.enum(HVAC_PLAN_OVERLAY_MODES).optional(),
    showLegend: z.boolean().optional(),
    showLabels: z.boolean().optional(),
  })
  .strict();

export function hvacPlanOverlayRefusal(hints: object, viewType: ViewElement["viewType"]): string | null {
  if (viewType !== "floor_plan" && viewType !== "ceiling_plan") {
    return "HVAC color overlays draw on floor and ceiling plans. Set them on a floor or ceiling plan.";
  }
  const p = hints as HvacPlanOverlayViewProps;
  if (p.mode !== undefined && p.mode !== "off" && !peerReads(VIEW_ANALYSIS_OVERLAY_FEATURE)) {
    return "HVAC plan overlays can't be saved yet: the model server this model is open on is an older version.";
  }
  return null;
}

const DUCT_HIGH_VELOCITY_FPM = 1200;

type Rgb = readonly [number, number, number];

const THERMAL_STOPS: readonly Rgb[] = [
  [31, 64, 173],  // cool blue (low)
  [38, 166, 199], // cyan-teal
  [242, 209, 56], // amber-yellow
  [235, 97, 36],  // warm orange
  [199, 20, 36],  // deep crimson (peak)
];

function lerpRgb(stops: readonly Rgb[], tRaw: number): Rgb {
  const t = Math.max(0, Math.min(1, Number.isFinite(tRaw) ? tRaw : 0));
  const scaled = t * (stops.length - 1);
  const idx = Math.min(stops.length - 2, Math.floor(scaled));
  const f = scaled - idx;
  const a = stops[idx]!;
  const b = stops[idx + 1]!;
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

function rgbToHex(rgb: Rgb, lightenTowardsWhite = 0): string {
  const mix = Math.max(0, Math.min(0.85, lightenTowardsWhite));
  const ch = (c: number) => Math.round(c + (255 - c) * mix).toString(16).padStart(2, "0");
  return `#${ch(rgb[0])}${ch(rgb[1])}${ch(rgb[2])}`;
}

function thermalHex(value: number, min: number, max: number, lighten = 0): string {
  const span = Math.max(1e-6, max - min);
  return rgbToHex(lerpRgb(THERMAL_STOPS, (value - min) / span), lighten);
}

function resolveViewLevelId(model: ModelState, view: ViewElement): ElementId | null {
  const levels = elementsOfKind(model.elements, "level");
  const ref = view.props?.level;
  if (ref) {
    const match = levels.find((l) => l.id === ref || l.name === ref);
    if (match) return match.id;
  }
  const refElev = view.props?.levelElevationMm;
  if (typeof refElev === "number" && Number.isFinite(refElev)) {
    const match = levels.find((l) => Math.abs(l.elevationMm - refElev) < 25);
    if (match) return match.id;
  }
  return null;
}

function polygonAreaMm2(pts: readonly Vec2[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

function polygonCentroid(pts: readonly Vec2[]): Vec2 {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    const cross = a.x * b.y - b.x * a.y;
    area += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area) < 1e-6) {
    const sx = pts.reduce((acc, p) => acc + p.x, 0) / Math.max(1, pts.length);
    const sy = pts.reduce((acc, p) => acc + p.y, 0) / Math.max(1, pts.length);
    return { x: sx, y: sy };
  }
  return { x: cx / (3 * area), y: cy / (3 * area) };
}

function ductHalfWidthMm(seg: RunSegment): number {
  switch (seg.size.shape) {
    case "rect":
      return Math.max(140, seg.size.width * 0.5);
    case "round":
      return Math.max(120, seg.size.diameter * 0.5);
    case "pipe":
      return Math.max(100, seg.size.nominalMm * 0.5);
    case "conduit":
      return Math.max(100, seg.size.tradeSizeMm * 0.5);
    default:
      return 120;
  }
}

function rectRibbonPolygon(a: Vec2, b: Vec2, halfWidthMm: number): readonly Vec2[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) {
    return [
      { x: a.x - halfWidthMm, y: a.y - halfWidthMm },
      { x: a.x + halfWidthMm, y: a.y - halfWidthMm },
      { x: a.x + halfWidthMm, y: a.y + halfWidthMm },
      { x: a.x - halfWidthMm, y: a.y + halfWidthMm },
    ];
  }
  const nx = (-dy / len) * halfWidthMm;
  const ny = (dx / len) * halfWidthMm;
  return [
    { x: a.x + nx, y: a.y + ny },
    { x: b.x + nx, y: b.y + ny },
    { x: b.x - nx, y: b.y - ny },
    { x: a.x - nx, y: a.y - ny },
  ];
}

function spaceLoadDensityBtuhPerFt2(
  model: ModelState,
  space: Space,
  kind: "cooling" | "heating",
  floorAreaFt2: number,
): number | null {
  if (floorAreaFt2 <= 0.1) return null;
  const channel = kind === "cooling" ? "hvac.cooling_total" : "hvac.heating_total";
  let totalW = 0;
  let found = false;
  for (const lp of elementsOfKind(model.elements, "load_point")) {
    const anchor = loadAnchorOf(lp);
    if (anchor?.kind !== "space" || anchor.id !== space.id) continue;
    const ch = bagMeasure(lp.values, channel, "thermal_power");
    if (ch && Number.isFinite(ch.value) && ch.value > 0) {
      totalW += ch.value;
      found = true;
    }
  }
  if (!found || totalW <= 0) return null;
  return convert(totalW, "W", "Btu/h") / floorAreaFt2;
}

interface LegendSpec {
  readonly title: string;
  readonly unit?: string;
  readonly minLabel?: string;
  readonly midLabel?: string;
  readonly maxLabel?: string;
  readonly note?: string;
  readonly swatches?: readonly { readonly color: string; readonly label: string }[];
  readonly lighten?: number;
}

function drawLegendCard(ctx: ViewGraphicsContext, legend: LegendSpec): void {
  const winW = ctx.window.max.x - ctx.window.min.x;
  const winH = ctx.window.max.y - ctx.window.min.y;
  const cardW = Math.min(76, Math.max(46, winW * 0.36));
  const hasSwatches = Boolean(legend.swatches && legend.swatches.length > 0);
  const cardH = hasSwatches
    ? 8.8 + (legend.swatches?.length ?? 0) * 4.0 + (legend.note ? 3.8 : 0)
    : 15.2 + (legend.note ? 3.8 : 0);
  if (winW < cardW + 4 || winH < cardH + 4) return;

  const x = ctx.window.max.x - cardW - 2.2;
  const y = ctx.window.max.y - cardH - 2.2;
  const prims = ctx.prims;

  prims.push({
    kind: "fill",
    points: [
      { x, y },
      { x: x + cardW, y },
      { x: x + cardW, y: y + cardH },
      { x, y: y + cardH },
    ],
    grey: 0.98,
    color: "#ffffff",
  });
  prims.push({
    kind: "rect",
    at: { x, y },
    size: { x: cardW, y: cardH },
    pen: "thin",
    color: "#334155",
  });
  prims.push({
    kind: "text",
    at: { x: x + 2.0, y: y + 3.4 },
    text: legend.unit ? `${legend.title} (${legend.unit})` : legend.title,
    size: 1.75,
    anchor: "start",
    bold: true,
    color: "#0f172a",
  });

  if (hasSwatches && legend.swatches) {
    legend.swatches.forEach((sw, i) => {
      const sy = y + 5.6 + i * 4.0;
      prims.push({
        kind: "fill",
        points: [
          { x: x + 2.0, y: sy },
          { x: x + 5.6, y: sy },
          { x: x + 5.6, y: sy + 2.4 },
          { x: x + 2.0, y: sy + 2.4 },
        ],
        grey: 0.5,
        color: sw.color,
      });
      prims.push({
        kind: "rect",
        at: { x: x + 2.0, y: sy },
        size: { x: 3.6, y: 2.4 },
        pen: "thin",
        color: "#0f172a",
      });
      prims.push({
        kind: "text",
        at: { x: x + 6.8, y: sy + 1.9 },
        text: sw.label,
        size: 1.45,
        anchor: "start",
        color: "#1e293b",
      });
    });
  } else {
    const barX = x + 2.0;
    const barY = y + 5.4;
    const barW = cardW - 4.0;
    const barH = 2.8;
    const steps = 12;
    const segW = barW / steps;
    const lighten = legend.lighten ?? 0;
    for (let i = 0; i < steps; i++) {
      const col = rgbToHex(lerpRgb(THERMAL_STOPS, (i + 0.5) / steps), lighten);
      const sx = barX + i * segW;
      prims.push({
        kind: "fill",
        points: [
          { x: sx, y: barY },
          { x: sx + segW + 0.08, y: barY },
          { x: sx + segW + 0.08, y: barY + barH },
          { x: sx, y: barY + barH },
        ],
        grey: 0.5,
        color: col,
      });
    }
    prims.push({
      kind: "rect",
      at: { x: barX, y: barY },
      size: { x: barW, y: barH },
      pen: "thin",
      color: "#475569",
    });
    const lblY = barY + barH + 2.6;
    if (legend.minLabel) {
      prims.push({ kind: "text", at: { x: barX, y: lblY }, text: legend.minLabel, size: 1.35, anchor: "start", color: "#334155" });
    }
    if (legend.midLabel) {
      prims.push({ kind: "text", at: { x: barX + barW * 0.5, y: lblY }, text: legend.midLabel, size: 1.35, anchor: "middle", color: "#334155" });
    }
    if (legend.maxLabel) {
      prims.push({ kind: "text", at: { x: barX + barW, y: lblY }, text: legend.maxLabel, size: 1.35, anchor: "end", color: "#334155" });
    }
  }

  if (legend.note) {
    const trimmed = legend.note.length > 54 ? `${legend.note.slice(0, 53)}…` : legend.note;
    prims.push({
      kind: "text",
      at: { x: x + 2.0, y: y + cardH - 1.5 },
      text: trimmed,
      size: 1.25,
      anchor: "start",
      color: "#475569",
    });
  }
}

interface DuctSplitInfo {
  readonly upstreamAtStart: boolean;
  readonly tapFraction: number;
}

function collectCriticalPathSplits(
  model: ModelState,
  reportBySystemId: ReadonlyMap<ElementId, SystemPressureReport>,
): {
  readonly criticalIdsBySystem: ReadonlyMap<ElementId, ReadonlySet<ElementId>>;
  readonly splitBySegId: ReadonlyMap<ElementId, DuctSplitInfo>;
} {
  const criticalIdsBySystem = new Map<ElementId, ReadonlySet<ElementId>>();
  const splitBySegId = new Map<ElementId, DuctSplitInfo>();
  for (const [sysId, report] of reportBySystemId) {
    if (!report.calculable || report.criticalPath.length === 0) continue;
    criticalIdsBySystem.set(sysId, new Set(report.criticalPath.map((s) => s.elementId)));
    for (let i = 0; i < report.criticalPath.length - 1; i++) {
      const curr = model.elements[report.criticalPath[i]!.elementId];
      const next = model.elements[report.criticalPath[i + 1]!.elementId];
      if (curr?.kind !== "run_segment" || next?.kind !== "run_fitting") continue;
      const dx = curr.end.x - curr.start.x;
      const dy = curr.end.y - curr.start.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1) continue;
      const tapT = ((next.position.x - curr.start.x) * dx + (next.position.y - curr.start.y) * dy) / lenSq;
      if (tapT <= 0.03 || tapT >= 0.97) continue;
      let upstreamAtStart = true;
      if (i > 0) {
        const prev = model.elements[report.criticalPath[i - 1]!.elementId];
        const prevPt =
          prev?.kind === "run_fitting"
            ? prev.position
            : prev?.kind === "run_segment"
              ? { x: (prev.start.x + prev.end.x) * 0.5, y: (prev.start.y + prev.end.y) * 0.5 }
              : null;
        if (prevPt) {
          upstreamAtStart =
            Math.hypot(prevPt.x - curr.start.x, prevPt.y - curr.start.y) <=
            Math.hypot(prevPt.x - curr.end.x, prevPt.y - curr.end.y);
        }
      }
      splitBySegId.set(curr.id, { upstreamAtStart, tapFraction: tapT });
    }
  }
  return { criticalIdsBySystem, splitBySegId };
}

function parseHints(raw: unknown): HvacPlanOverlayViewProps | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = hvacPlanOverlayViewPropsSchema.safeParse(raw);
  if (!parsed.success) return null;
  if (!parsed.data.mode || parsed.data.mode === "off") return null;
  return parsed.data;
}

function drawHvacPlanUnder(ctx: ViewGraphicsContext, rawHints: unknown): void {
  const hints = parseHints(rawHints);
  if (!hints || !hints.mode || hints.mode === "off") return;
  const levelId = resolveViewLevelId(ctx.model, ctx.view);

  if (hints.mode === "cooling_density" || hints.mode === "heating_density") {
    const kind = hints.mode === "cooling_density" ? "cooling" : "heating";
    const spaces = elementsOfKind(ctx.model.elements, "space").filter((s) => !levelId || s.levelId === levelId);
    const items: { space: Space; outlines: readonly (readonly Vec2[])[]; density: number }[] = [];
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = 0;
    for (const sp of spaces) {
      const outlines = spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3);
      if (outlines.length === 0) continue;
      const areaMm2 = outlines.reduce((acc, o) => acc + polygonAreaMm2(o), 0);
      const areaFt2 = areaMm2 / (304.8 * 304.8);
      const density = spaceLoadDensityBtuhPerFt2(ctx.model, sp, kind, areaFt2);
      if (density === null) continue;
      items.push({ space: sp, outlines, density });
      if (density < minVal) minVal = density;
      if (density > maxVal) maxVal = density;
    }
    if (items.length === 0) return;
    const lo = Math.max(0, Math.floor(minVal / 5) * 5);
    const hi = Math.max(lo + 10, Math.ceil(maxVal / 5) * 5);
    for (const item of items) {
      const fillHex = thermalHex(item.density, lo, hi, 0.56);
      for (const outline of item.outlines) {
        ctx.prims.push({
          kind: "fill",
          points: outline.map((p) => ctx.toPaper(p)),
          grey: 0.78,
          color: fillHex,
        });
      }
    }
    return;
  }

  if (hints.mode === "pressurization") {
    const report = pressurizationOf(ctx.model.elements);
    const spaces = elementsOfKind(ctx.model.elements, "space").filter((s) => !levelId || s.levelId === levelId);
    const bySpaceId = new Map<ElementId, number>();
    let peakAbs = 0.25;
    for (const z of report.zones) {
      const zNet = netCfm(z);
      if (zNet === null) continue;
      const zSpaces = spacesOfZone(ctx.model.elements, z.zoneId);
      const totalAreaFt2 = zSpaces.reduce(
        (acc, sp) => acc + spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3).reduce((a, o) => a + polygonAreaMm2(o), 0) / (304.8 * 304.8),
        0,
      );
      if (totalAreaFt2 <= 0.1) continue;
      const val = zNet / totalAreaFt2;
      peakAbs = Math.max(peakAbs, Math.abs(val));
      for (const sp of zSpaces) {
        if (!levelId || sp.levelId === levelId) bySpaceId.set(sp.id, val);
      }
    }
    const maxAbs = Math.ceil(peakAbs * 4) / 4;
    for (const sp of spaces) {
      const val = bySpaceId.get(sp.id);
      if (val === undefined) continue;
      const fillHex = thermalHex(val, -maxAbs, maxAbs, 0.56);
      for (const outline of spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3)) {
        ctx.prims.push({
          kind: "fill",
          points: outline.map((p) => ctx.toPaper(p)),
          grey: 0.8,
          color: fillHex,
        });
      }
    }
    return;
  }

  // Duct modes draw colored ribbons underneath duct linework so fittings/tags stay razor-sharp.
  const ductSystems = elementsOfKind(ctx.model.elements, "mep_system").filter((s) => s.domain === "duct");
  const systemById = new Map(ductSystems.map((s) => [s.id, s]));
  const reportBySystemId = new Map<ElementId, SystemPressureReport>();
  for (const sys of ductSystems) {
    const rep = systemPressure(ctx.model, sys.id);
    if (rep) reportBySystemId.set(sys.id, rep);
  }
  const segments = elementsOfKind(ctx.model.elements, "run_segment").filter(
    (seg) => systemById.has(seg.systemId) && (!levelId || seg.levelId === levelId),
  );
  if (segments.length === 0) return;

  if (hints.mode === "duct_velocity") {
    let maxVel = DUCT_HIGH_VELOCITY_FPM;
    const rows: { seg: RunSegment; vel: number }[] = [];
    for (const seg of segments) {
      const rep = reportBySystemId.get(seg.systemId);
      const elp = rep?.elements[seg.id];
      const sys = systemById.get(seg.systemId);
      const vel =
        elp?.kind === "segment"
          ? elp.velocityFpm
          : seg.flow > 0
            ? (ductPerformance(seg.flow, seg.size, seg.insulation, sys?.design)?.velocityFpm ?? 0)
            : 0;
      rows.push({ seg, vel });
      if (vel > maxVel) maxVel = vel;
    }
    const maxScale = Math.max(DUCT_HIGH_VELOCITY_FPM, Math.ceil(maxVel / 100) * 100);
    for (const { seg, vel } of rows) {
      const poly = rectRibbonPolygon(seg.start, seg.end, ductHalfWidthMm(seg) * 1.15);
      ctx.prims.push({
        kind: "fill",
        points: poly.map((p) => ctx.toPaper(p)),
        grey: 0.5,
        color: thermalHex(vel, 0, maxScale, 0.25),
      });
    }
    return;
  }

  if (hints.mode === "duct_critical_path") {
    const { criticalIdsBySystem, splitBySegId } = collectCriticalPathSplits(ctx.model, reportBySystemId);
    for (const seg of segments) {
      const isCrit = criticalIdsBySystem.get(seg.systemId)?.has(seg.id) ?? false;
      const hw = ductHalfWidthMm(seg) * 1.22;
      const split = isCrit ? splitBySegId.get(seg.id) : undefined;
      if (split) {
        const tap: Vec2 = {
          x: seg.start.x + (seg.end.x - seg.start.x) * split.tapFraction,
          y: seg.start.y + (seg.end.y - seg.start.y) * split.tapFraction,
        };
        const segs: readonly { a: Vec2; b: Vec2; crit: boolean }[] = [
          { a: seg.start, b: tap, crit: split.upstreamAtStart },
          { a: tap, b: seg.end, crit: !split.upstreamAtStart },
        ];
        for (const sub of segs) {
          if (Math.hypot(sub.b.x - sub.a.x, sub.b.y - sub.a.y) < 1) continue;
          ctx.prims.push({
            kind: "fill",
            points: rectRibbonPolygon(sub.a, sub.b, hw).map((p) => ctx.toPaper(p)),
            grey: 0.5,
            color: sub.crit ? "#f87171" : "#86efac",
          });
        }
      } else {
        ctx.prims.push({
          kind: "fill",
          points: rectRibbonPolygon(seg.start, seg.end, hw).map((p) => ctx.toPaper(p)),
          grey: 0.5,
          color: isCrit ? "#f87171" : "#86efac",
        });
      }
    }
  }
}

function drawHvacPlanOver(ctx: ViewGraphicsContext, rawHints: unknown): void {
  const hints = parseHints(rawHints);
  if (!hints || !hints.mode || hints.mode === "off") return;
  const levelId = resolveViewLevelId(ctx.model, ctx.view);
  const showLegend = hints.showLegend !== false;
  const showLabels = hints.showLabels !== false;

  if (hints.mode === "cooling_density" || hints.mode === "heating_density") {
    const kind = hints.mode === "cooling_density" ? "cooling" : "heating";
    const spaces = elementsOfKind(ctx.model.elements, "space").filter((s) => !levelId || s.levelId === levelId);
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = 0;
    const labels: { pt: Vec2; text: string }[] = [];
    for (const sp of spaces) {
      const outlines = spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3);
      if (outlines.length === 0) continue;
      const areaFt2 = outlines.reduce((acc, o) => acc + polygonAreaMm2(o), 0) / (304.8 * 304.8);
      const density = spaceLoadDensityBtuhPerFt2(ctx.model, sp, kind, areaFt2);
      if (density === null) continue;
      if (density < minVal) minVal = density;
      if (density > maxVal) maxVal = density;
      const c = polygonCentroid(outlines[0]!);
      labels.push({ pt: ctx.toPaper(c), text: `${density.toFixed(1)} Btu/h·ft²` });
    }
    if (labels.length === 0) return;
    if (showLabels) {
      for (const lbl of labels) {
        ctx.prims.push({
          kind: "text",
          at: { x: lbl.pt.x, y: lbl.pt.y + 3.4 },
          text: lbl.text,
          size: 1.55,
          anchor: "middle",
          bold: true,
          color: "#7f1d1d",
          mask: true,
        });
      }
    }
    if (showLegend) {
      const lo = Math.max(0, Math.floor(minVal / 5) * 5);
      const hi = Math.max(lo + 10, Math.ceil(maxVal / 5) * 5);
      drawLegendCard(ctx, {
        title: kind === "cooling" ? "Cooling Load Density" : "Heating Load Density",
        unit: "Btu/h·ft²",
        minLabel: `${lo}`,
        midLabel: `${Math.round((lo + hi) * 0.5)}`,
        maxLabel: `${hi}`,
        lighten: 0.56,
      });
    }
    return;
  }

  if (hints.mode === "pressurization") {
    const report = pressurizationOf(ctx.model.elements);
    const bySpaceId = new Map<ElementId, number>();
    let peakAbs = 0.25;
    for (const z of report.zones) {
      const zNet = netCfm(z);
      if (zNet === null) continue;
      const zSpaces = spacesOfZone(ctx.model.elements, z.zoneId);
      const totalAreaFt2 = zSpaces.reduce(
        (acc, sp) => acc + spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3).reduce((a, o) => a + polygonAreaMm2(o), 0) / (304.8 * 304.8),
        0,
      );
      if (totalAreaFt2 <= 0.1) continue;
      const val = zNet / totalAreaFt2;
      peakAbs = Math.max(peakAbs, Math.abs(val));
      for (const sp of zSpaces) {
        if (!levelId || sp.levelId === levelId) bySpaceId.set(sp.id, val);
      }
    }
    let count = 0;
    for (const [spId, val] of bySpaceId) {
      const sp = ctx.model.elements[spId];
      if (sp?.kind !== "space") continue;
      const outlines = spaceOutlines(ctx.model.elements, sp).filter((o) => o.length >= 3);
      if (outlines.length === 0) continue;
      count += 1;
      if (showLabels) {
        const c = ctx.toPaper(polygonCentroid(outlines[0]!));
        ctx.prims.push({
          kind: "text",
          at: { x: c.x, y: c.y + 3.4 },
          text: `${val >= 0 ? "+" : ""}${val.toFixed(2)} CFM/ft²`,
          size: 1.5,
          anchor: "middle",
          bold: true,
          color: val >= 0 ? "#9a3412" : "#1e3a8a",
          mask: true,
        });
      }
    }
    if (count > 0 && showLegend) {
      const maxAbs = Math.ceil(peakAbs * 4) / 4;
      drawLegendCard(ctx, {
        title: "Space Pressurization",
        unit: "CFM/ft²",
        minLabel: `-${maxAbs.toFixed(2)}`,
        midLabel: "0.00",
        maxLabel: `+${maxAbs.toFixed(2)}`,
        note: "Blue = negative (−), Red = positive (+)",
        lighten: 0.56,
      });
    }
    return;
  }

  const ductSystems = elementsOfKind(ctx.model.elements, "mep_system").filter((s) => s.domain === "duct");
  const systemById = new Map(ductSystems.map((s) => [s.id, s]));
  const reportBySystemId = new Map<ElementId, SystemPressureReport>();
  for (const sys of ductSystems) {
    const rep = systemPressure(ctx.model, sys.id);
    if (rep) reportBySystemId.set(sys.id, rep);
  }
  const segments = elementsOfKind(ctx.model.elements, "run_segment").filter(
    (seg) => systemById.has(seg.systemId) && (!levelId || seg.levelId === levelId),
  );
  if (segments.length === 0) return;

  if (hints.mode === "duct_velocity") {
    let maxVel = DUCT_HIGH_VELOCITY_FPM;
    let highCount = 0;
    for (const seg of segments) {
      const rep = reportBySystemId.get(seg.systemId);
      const elp = rep?.elements[seg.id];
      const sys = systemById.get(seg.systemId);
      const vel =
        elp?.kind === "segment"
          ? elp.velocityFpm
          : seg.flow > 0
            ? (ductPerformance(seg.flow, seg.size, seg.insulation, sys?.design)?.velocityFpm ?? 0)
            : 0;
      if (vel > maxVel) maxVel = vel;
      if (vel > DUCT_HIGH_VELOCITY_FPM) {
        highCount += 1;
        ctx.prims.push({
          kind: "line",
          a: ctx.toPaper(seg.start),
          b: ctx.toPaper(seg.end),
          pen: "medium",
          color: "#b91c1c",
        });
      }
    }
    if (showLegend) {
      const maxScale = Math.max(DUCT_HIGH_VELOCITY_FPM, Math.ceil(maxVel / 100) * 100);
      drawLegendCard(ctx, {
        title: "Duct Air Velocity",
        unit: "FPM",
        minLabel: "0",
        midLabel: `${DUCT_HIGH_VELOCITY_FPM}`,
        maxLabel: `${maxScale}`,
        note: `${highCount} high-velocity segment${highCount === 1 ? "" : "s"} (> ${DUCT_HIGH_VELOCITY_FPM} FPM)`,
        lighten: 0.25,
      });
    }
    return;
  }

  if (hints.mode === "duct_critical_path") {
    const { criticalIdsBySystem, splitBySegId } = collectCriticalPathSplits(ctx.model, reportBySystemId);
    const visibleSys = new Set<ElementId>();
    for (const seg of segments) {
      visibleSys.add(seg.systemId);
      const isCrit = criticalIdsBySystem.get(seg.systemId)?.has(seg.id) ?? false;
      if (!isCrit) continue;
      const split = splitBySegId.get(seg.id);
      const a = seg.start;
      const b = split
        ? {
            x: seg.start.x + (seg.end.x - seg.start.x) * split.tapFraction,
            y: seg.start.y + (seg.end.y - seg.start.y) * split.tapFraction,
          }
        : seg.end;
      const pA = split && !split.upstreamAtStart ? b : a;
      const pB = split && !split.upstreamAtStart ? seg.end : b;
      ctx.prims.push({
        kind: "line",
        a: ctx.toPaper(pA),
        b: ctx.toPaper(pB),
        pen: "heavy",
        color: "#b91c1c",
      });
    }
    const reports = [...visibleSys]
      .map((id) => reportBySystemId.get(id))
      .filter((r): r is SystemPressureReport => Boolean(r && r.calculable && r.requiredEspPa > 0))
      .sort((a, b) => b.requiredEspPa - a.requiredEspPa);
    const gov = reports[0] ?? null;
    if (showLegend) {
      drawLegendCard(ctx, {
        title: "Duct Critical Path",
        unit: "in. w.g.",
        note: gov
          ? `Governing: ${gov.rootLabel || gov.systemName} ${gov.systemName} · REQ ESP ${gov.requiredEspInWc.toFixed(2)} in. w.g.`
          : "Static-pressure critical path",
        swatches: [
          { color: "#f87171", label: "Critical Path (Governing ESP)" },
          { color: "#86efac", label: "Non-Critical Branch / Trunk" },
        ],
      });
    }
  }
}

export const HVAC_PLAN_OVERLAY_ROW: ViewGraphicsRow = {
  id: "mechanical.hvac_overlay",
  label: "HVAC thermal & duct color overlay",
  hintsKey: "hvacOverlay",
  layer: "under_parts",
  order: 42,
  draw: drawHvacPlanUnder,
  drawOver: drawHvacPlanOver,
  hintsSchema: hvacPlanOverlayViewPropsSchema,
  hintsRefusal: hvacPlanOverlayRefusal,
};
