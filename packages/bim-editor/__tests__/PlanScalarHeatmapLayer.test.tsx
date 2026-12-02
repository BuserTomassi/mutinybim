// SPDX-License-Identifier: Apache-2.0

import { render } from '@testing-library/react'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { elementsOfKind, type ViewFrame } from '@permitzip/bim-kernel'
import { buildHvacHeatmap } from '../src/editor/ventilation/hvac-heatmap'
import { PlanScalarHeatmapLayer } from '../src/editor/views-sheets/PlanScalarHeatmapLayer'

beforeAll(() => {
  installFirstPartyAddOns()
})

describe('PlanScalarHeatmapLayer (#354 2D floor-plan overlays)', () => {
  it('projects 2D cooling density and duct critical-path overlays onto Level 1 floor plans without bleeding Level 2 cells', () => {
    const model = createShowcaseDemoModel('showcase-2d-overlay')
    const l1View = elementsOfKind(model.elements, 'view').find((v) => v.viewType === 'floor_plan' && (v.props?.level === 'L1' || v.props?.level === 'Level 1'))
    expect(l1View).toBeDefined()

    const frame: ViewFrame = {
      center: { x: 200, y: 150 },
      size: { x: 400, y: 300 },
      scale: 100,
      modelCenter: { x: 10000, y: 5000 },
    }

    const cooling = buildHvacHeatmap(model, 'cooling_density', null)
    expect(cooling.overlay).not.toBeNull()
    const { container: c1 } = render(
      <svg>
        <PlanScalarHeatmapLayer model={model} overlay={cooling.overlay!} viewports={[{ view: l1View!, frame }]} />
      </svg>,
    )
    const coolingPolys = c1.querySelectorAll('[data-testid="plan-scalar-heatmap-layer"] polygon')
    expect(coolingPolys.length).toBeGreaterThan(20)
    expect(coolingPolys.length).toBeLessThan(cooling.overlay!.cells.length) // L2 filtered out!

    const crit = buildHvacHeatmap(model, 'duct_critical_path', null)
    expect(crit.overlay).not.toBeNull()
    const { container: c2 } = render(
      <svg>
        <PlanScalarHeatmapLayer model={model} overlay={crit.overlay!} viewports={[{ view: l1View!, frame }]} />
      </svg>,
    )
    const redOutlined = c2.querySelectorAll('[data-testid="plan-scalar-heatmap-layer"] polygon[stroke="#b91c1c"]')
    expect(redOutlined.length).toBeGreaterThan(0)
  })
})
