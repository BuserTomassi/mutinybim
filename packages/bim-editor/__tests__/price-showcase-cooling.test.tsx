/** @jest-environment jsdom */
// The sample price books charge $68,000 or so for each cooling machine under 23 64 26. The code also covers the
// cooling pipe, whose segments were each charged that on top of their length: $1.36M in the engineer's estimate.
import '@testing-library/jest-dom'
import { render, screen } from '@testing-library/react'
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { priceWithBook } from '../src/contracts/bim/cost-source/cost-source'
import { readablePriceBookResponse } from '../src/contracts/bim/cost-source/schemas'
import { PricedTwiceNotice } from '../src/editor/schedules/PriceWith'
import { createLocalDataHost } from '../src/host/local-data'

const CODE = '23 64 26'
const host = createLocalDataHost(undefined, undefined, { showcaseSeed: true })
const model = createShowcaseDemoModel()

describe('the sample price books on the Showcase', () => {
  it.each(['campus-ref-2026', 'gc-bid-apex-2026', 'gc-bid-summit-2026'])('%s prices cooling pipe by length and machines by count', async (bookId) => {
    const readable = readablePriceBookResponse.parse(await (await host.costSource!.read({ id: bookId, projectId: 'showcase-demo' })).json())
    const priced = priceWithBook(model, readable)
    const cooling = priced.lines.filter((l) => l.code === CODE)
    expect(new Set(cooling.map((l) => `${l.classId} ${l.measure}`))).toEqual(new Set(['mep.mechanical_equipment qto.count', 'mep.pipe qto.length']))
    expect(priced.pricedTwice?.filter((t) => t.code === CODE) ?? []).toEqual([])
    expect(priced.unpriced.filter((u) => u.code === CODE)).toEqual([])
  })
})

describe('Price with: elements priced two ways', () => {
  it('shows nothing when there are none', () => {
    const { container } = render(<PricedTwiceNotice items={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('names them in words', () => {
    render(<PricedTwiceNotice items={[{ system: 'firm:a', code: 'A1', classId: 'mep.pipe', measures: ['qto.count', 'qto.length'], elementIds: ['p'], message: 'A1: 1 element (Pipes) is priced by count and by length, and the total adds them.' }]} />)
    expect(screen.getByTestId('price-with-priced-twice')).toHaveTextContent('Some elements are priced two ways under one code')
    expect(screen.getByTestId('price-with-priced-twice-item')).toHaveTextContent('priced by count and by length')
  })
})
