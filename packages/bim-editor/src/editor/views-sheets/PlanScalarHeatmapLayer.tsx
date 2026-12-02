// SPDX-License-Identifier: Apache-2.0
'use client'

import { useMemo } from 'react'
import { modelToPaper, type ModelState, type ViewElement, type ViewFrame, type Vec2 } from '@permitzip/bim-kernel'
import { sampleHeatmapColor, type ScalarHeatmapCell, type ScalarHeatmapOverlay } from '@permitzip/bim-viewer-3d'

export interface PlanOverlayViewport {
  readonly view: ViewElement
  readonly frame: ViewFrame
}

interface Props {
  readonly model: ModelState
  readonly overlay: ScalarHeatmapOverlay
  readonly viewports: readonly PlanOverlayViewport[]
}

const PLAN_VIEW_TYPES: ReadonlySet<string> = new Set(['floor_plan', 'ceiling_plan'])

/** Resolve the nominal elevation range [minZ, maxZ) in kernel mm for a 2D plan view so L2 cells don't bleed onto L1 plans. */
function levelBandMm(model: ModelState, view: ViewElement): readonly [number, number] | null {
  const levels = Object.values(model.elements)
    .filter((el): el is Extract<typeof el, { kind: 'level' }> => el.kind === 'level')
    .sort((a, b) => a.elevationMm - b.elevationMm)
  if (levels.length === 0) return null

  const refLevel = view.props?.level
  const refElev = view.props?.levelElevationMm
  let idx = -1
  if (refLevel) {
    idx = levels.findIndex((l) => l.id === refLevel || l.name === refLevel)
  }
  if (idx < 0 && typeof refElev === 'number' && Number.isFinite(refElev)) {
    idx = levels.findIndex((l) => Math.abs(l.elevationMm - refElev) < 25)
  }
  if (idx < 0) return null

  const base = levels[idx]!.elevationMm
  // Find next full-story level (> 1800 mm above base, skipping ceiling datum levels like L1_CLG if they're intermediate)
  let nextTop = Number.POSITIVE_INFINITY
  for (let i = idx + 1; i < levels.length; i++) {
    const candidate = levels[i]!.elevationMm
    if (candidate - base > 2800) {
      nextTop = candidate - 50
      break
    }
  }
  return [base - 150, nextTop]
}

function cellCornersModel(cell: ScalarHeatmapCell): readonly [Vec2, Vec2, Vec2, Vec2] {
  const hw = Math.max(1, cell.widthMm) * 0.5
  const hd = Math.max(1, cell.depthMm) * 0.5
  const rad = ((cell.rotationDeg ?? 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const pt = (lx: number, ly: number): Vec2 => ({
    x: cell.xMm + lx * cos - ly * sin,
    y: cell.yMm + lx * sin + ly * cos,
  })
  return [pt(-hw, -hd), pt(hw, -hd), pt(hw, hd), pt(-hw, hd)]
}

function rgbCss(r: number, g: number, b: number): string {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`
}

/**
 * Projects a trade-agnostic `ScalarHeatmapOverlay` (HVAC cooling/heating density,
 * pressurization, duct velocity, critical path, or Electrical photometrics) directly
 * onto every open 2D floor/ceiling plan view or plan viewport on a sheet.
 */
export function PlanScalarHeatmapLayer({ model, overlay, viewports }: Props) {
  const rendered = useMemo(() => {
    const palette = overlay.palette ?? 'viridis'
    const baseOpacity = Math.max(0.15, Math.min(0.85, (overlay.opacity ?? 0.72) * 0.62))
    return viewports
      .filter((vp) => PLAN_VIEW_TYPES.has(vp.view.viewType))
      .map((vp) => {
        const band = levelBandMm(model, vp.view)
        const cells = band
          ? overlay.cells.filter((c) => c.zMm >= band[0] && c.zMm < band[1])
          : overlay.cells
        const polys = cells.map((cell, idx) => {
          const corners = cellCornersModel(cell).map((p) => modelToPaper(vp.frame, p))
          const pts = corners.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')
          const [r, g, b] = sampleHeatmapColor(
            cell.value,
            overlay.minValue,
            overlay.maxValue,
            palette,
            overlay.threshold,
            cell.fail,
          )
          return {
            key: `${vp.view.id}-${idx}`,
            pts,
            fill: rgbCss(r, g, b),
            fail: Boolean(cell.fail),
          }
        })
        const halfW = vp.frame.size.x * 0.5
        const halfH = vp.frame.size.y * 0.5
        return {
          viewId: vp.view.id,
          clipRect: {
            min: { x: vp.frame.center.x - halfW, y: vp.frame.center.y - halfH },
            max: { x: vp.frame.center.x + halfW, y: vp.frame.center.y + halfH },
          },
          polys,
          baseOpacity,
        }
      })
      .filter((entry) => entry.polys.length > 0)
  }, [model, overlay, viewports])

  if (rendered.length === 0) return null

  return (
    <g data-testid="plan-scalar-heatmap-layer" pointerEvents="none">
      {rendered.map((entry) => {
        const clipId = `plan-heatmap-clip-${entry.viewId.replace(/[^a-zA-Z0-9_-]/g, '_')}`
        const w = Math.max(0, entry.clipRect.max.x - entry.clipRect.min.x)
        const h = Math.max(0, entry.clipRect.max.y - entry.clipRect.min.y)
        return (
          <g key={entry.viewId}>
            <defs>
              <clipPath id={clipId}>
                <rect x={entry.clipRect.min.x} y={entry.clipRect.min.y} width={w} height={h} />
              </clipPath>
            </defs>
            <g clipPath={`url(#${clipId})`}>
              {entry.polys.map((poly) => (
                <polygon
                  key={poly.key}
                  points={poly.pts}
                  fill={poly.fill}
                  fillOpacity={poly.fail ? Math.min(0.82, entry.baseOpacity + 0.18) : entry.baseOpacity}
                  stroke={poly.fail ? '#b91c1c' : 'none'}
                  strokeWidth={poly.fail ? 0.45 : 0}
                />
              ))}
            </g>
          </g>
        )
      })}
    </g>
  )
}
