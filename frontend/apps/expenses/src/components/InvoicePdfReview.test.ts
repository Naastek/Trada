import { describe, expect, it } from 'vitest'
import { highlightedIndexes } from './invoicePdfHighlight'

describe('InvoicePdfReview recognition coordinates', () => {
  it('marks every positioned PDF text item intersecting a recognized value', () => {
    expect([...highlightedIndexes(
      ['价税合计', '（小写）', '￥', '48', '.', '00', '项目名称', '出租', '车'],
      ['48.00', '出租车'],
    )]).toEqual([3, 4, 5, 7, 8])
  })

  it('does not highlight unrelated adjacent tax values', () => {
    expect([...highlightedIndexes(['税额', '2.72', '价税合计', '48.00'], ['48.00'])]).toEqual([3])
  })

  it('only highlights the last matching total amount when the same amount appears more than once', () => {
    expect([...highlightedIndexes(['税额', '48.00', '价税合计', '48.00'], [], ['48.00'])]).toEqual([3])
  })
})
