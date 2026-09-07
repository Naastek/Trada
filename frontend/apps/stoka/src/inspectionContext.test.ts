// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { matrixCompatibleInspectionContext, readInspectionContext, writeInspectionContext } from './inspectionContext'

describe('inspection context', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('keeps only valid dates, supported grain and currently available IDs', () => {
    const context = JSON.stringify({
      from: '2026-09-07', to: '2026-10-06', grain: 'day',
      productIds: ['SKU-1', 'unknown', 'SKU-1'], warehouseIds: ['WH-1'], customerIds: ['other'], extra: 'ignored',
    })
    expect(readInspectionContext(`?sdtInspection=${encodeURIComponent(context)}`, {
      productIds: ['SKU-1'], warehouseIds: ['WH-1'], customerIds: ['CUST-1'],
    })).toEqual({ from: '2026-09-07', to: '2026-10-06', grain: 'day', productIds: ['SKU-1'], warehouseIds: ['WH-1'] })
    expect(readInspectionContext(`?sdtInspection=${encodeURIComponent(JSON.stringify({ from: '2026-02-30', to: 'bad' }))}`)).toEqual({})
  })

  it('caps only the legacy matrix display range and preserves unrelated URL state', () => {
    expect(matrixCompatibleInspectionContext({ from: '2026-09-07', to: '2027-09-06', grain: 'day' })).toEqual({
      context: { from: '2026-09-07', to: '2026-12-07', grain: 'day' }, truncated: true,
    })
    expect(matrixCompatibleInspectionContext({ from: '2026-09-07', to: '2026-12-06', grain: 'week' })).toEqual({
      context: { from: '2026-09-07', to: '2026-12-06', grain: 'week' }, truncated: false,
    })

    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&keep=yes#matrix')
    writeInspectionContext({ from: '2026-09-07', to: '2026-10-06', grain: 'week' })
    expect(window.location.hash).toBe('#matrix')
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('yes')
    expect(readInspectionContext()).toEqual({ from: '2026-09-07', to: '2026-10-06', grain: 'week' })
  })
})
