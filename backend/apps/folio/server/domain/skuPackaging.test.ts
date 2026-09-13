import { describe, expect, it } from 'vitest'

import { normalizeSkuPackaging } from './skuPackaging.js'

describe('Folio SKU packaging contract', () => {
  it('generates a stable specification from structured packaging facts', () => {
    expect(normalizeSkuPackaging({ contentAmount: 500, contentUnit: 'mL', packageUnit: '瓶', netWeightAmount: null, netWeightUnit: null }))
      .toMatchObject({ specification: '500 mL/瓶', netWeightKg: null })
    expect(normalizeSkuPackaging({ contentAmount: 16, contentUnit: 'kg', packageUnit: '箱', netWeightAmount: null, netWeightUnit: null }))
      .toMatchObject({ specification: '16 kg/箱', netWeightAmount: 16, netWeightUnit: 'kg', netWeightKg: 16 })
  })

  it('preserves an unknown package unit and an incomplete specification without guessing', () => {
    expect(normalizeSkuPackaging({ contentAmount: 12, contentUnit: 'kg', packageUnit: null, netWeightAmount: null, netWeightUnit: null }))
      .toMatchObject({ specification: '12 kg', netWeightKg: 12 })
    expect(normalizeSkuPackaging({ contentAmount: null, contentUnit: null, packageUnit: '箱', netWeightAmount: null, netWeightUnit: null }))
      .toMatchObject({ specification: '待完善规格', netWeightKg: null })
  })

  it('canonicalizes tonne aliases and validates matching mass facts with exact grams', () => {
    expect(normalizeSkuPackaging({ contentAmount: 0.001, contentUnit: '吨', packageUnit: '箱', netWeightAmount: 1, netWeightUnit: 'kg' }))
      .toMatchObject({ contentUnit: 'MT', netWeightUnit: 'kg', netWeightKg: 1 })
    expect(() => normalizeSkuPackaging({ contentAmount: 500, contentUnit: 'g', packageUnit: '袋', netWeightAmount: 0.6, netWeightUnit: 'kg' }))
      .toThrow('每包装净重与每包装净含量换算结果不一致')
    expect(() => normalizeSkuPackaging({ contentAmount: 0.5, contentUnit: 'g', packageUnit: '袋', netWeightAmount: null, netWeightUnit: null }))
      .toThrow('重量必须精确到整克')
  })

  it('never assumes density for capacity and requires number/unit pairs', () => {
    expect(normalizeSkuPackaging({ contentAmount: 20, contentUnit: 'L', packageUnit: '桶', netWeightAmount: null, netWeightUnit: null }))
      .toMatchObject({ netWeightKg: null, netWeightAmount: null, netWeightUnit: null })
    expect(() => normalizeSkuPackaging({ contentAmount: 20, contentUnit: null, packageUnit: '桶', netWeightAmount: null, netWeightUnit: null }))
      .toThrow('每包装净含量必须选择计量单位')
    expect(() => normalizeSkuPackaging({ contentAmount: null, contentUnit: null, packageUnit: '桶', netWeightAmount: 20, netWeightUnit: null }))
      .toThrow('每包装净重必须选择净重单位')
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.2345, 1_000_000_000])('rejects invalid packaging amount %s', (amount) => {
    expect(() => normalizeSkuPackaging({ contentAmount: amount, contentUnit: 'kg', packageUnit: '箱', netWeightAmount: null, netWeightUnit: null })).toThrow()
  })
})
