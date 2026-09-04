import { describe, expect, it } from 'vitest'
import { allocateRoundedProductQuantities, distributeBoxesByRatio, resolveProductQuantity } from './productQuantity.js'

describe('resolveProductQuantity', () => {
  const twelveKgProduct = { id: 'SKU-12KG', box_weight_kg: '12.000' }

  it('accepts zero only when requested, while retaining input, weight and consistency validation', () => {
    const resolve = (input: Parameters<typeof resolveProductQuantity>[0]) =>
      resolveProductQuantity(input, twelveKgProduct, '计划总量', '计划箱数', { allowZero: true })
    for (const input of [{ boxQty: 0 }, { boxQty: '0', qtyTon: '0.000' }, { qtyTon: 0 }]) {
      expect(resolve(input)).toEqual({ boxQty: 0, qtyTon: '0.000', roundedFromBoxQty: false })
    }
    for (const input of [{}, { boxQty: '' }, { boxQty: -1 }, { boxQty: 0.5 }, { boxQty: false },
      { boxQty: '2147483648' }, { boxQty: 0, qtyTon: 1 }, { boxQty: 1, qtyTon: 0 }]) {
      expect(() => resolve(input)).toThrow()
    }
    expect(() => resolveProductQuantity({ boxQty: 0 }, twelveKgProduct, '订单量', '订单箱数')).toThrow()
    expect(() => resolveProductQuantity({ boxQty: 0 }, { id: 'missing', box_weight_kg: null },
      '计划总量', '计划箱数', { allowZero: true })).toThrow()
    expect(() => resolveProductQuantity({ boxQty: 1 }, { id: 'tiny', box_weight_kg: '0.001' },
      '计划总量', '计划箱数', { allowZero: true })).toThrow()
    expect(allocateRoundedProductQuantities([0, 1, 0], twelveKgProduct, '拆分量', '拆分箱数', { allowZero: true }))
      .toEqual([
        { boxQty: 0, qtyTon: '0.000', roundedFromBoxQty: false },
        { boxQty: 1, qtyTon: '0.012', roundedFromBoxQty: false },
        { boxQty: 0, qtyTon: '0.000', roundedFromBoxQty: false },
      ])
  })

  it('uses exact box weight so 0.012 ton is exactly one 12kg box', () => {
    expect(resolveProductQuantity({ qtyTon: '0.012' }, twelveKgProduct, '订单吨数', '订单箱数')).toEqual({
      qtyTon: '0.012',
      boxQty: 1,
      roundedFromBoxQty: false,
    })
  })

  it('uses an explicit integer box count and explicitly rounds unavoidable gram fractions to scale 3', () => {
    expect(resolveProductQuantity(
      { boxQty: 1 },
      { id: 'SKU-16-5KG', box_weight_kg: '16.500' },
      '订单吨数',
      '订单箱数',
    )).toEqual({ qtyTon: '0.017', boxQty: 1, roundedFromBoxQty: true })
    expect(resolveProductQuantity(
      { qtyTon: '0.017', boxQty: 1 },
      { id: 'SKU-16-5KG', box_weight_kg: '16.500' },
      '订单吨数',
      '订单箱数',
    )).toEqual({ qtyTon: '0.017', boxQty: 1, roundedFromBoxQty: true })
  })

  it('inverts a rounded scale-3 ton quantity when exactly one integer box count can produce it', () => {
    const product = { id: 'SKU-16-5KG', box_weight_kg: '16.500' }
    expect(resolveProductQuantity({ qtyTon: '0.017' }, product, '订单吨数', '订单箱数')).toEqual({
      qtyTon: '0.017',
      boxQty: 1,
      roundedFromBoxQty: true,
    })
    expect(resolveProductQuantity({ qtyTon: '0.033' }, product, '订单吨数', '订单箱数')).toEqual({
      qtyTon: '0.033',
      boxQty: 2,
      roundedFromBoxQty: false,
    })
  })

  it('rejects zero-candidate rounded tons and requires a box count when several candidates round identically', () => {
    expect(() => resolveProductQuantity(
      { qtyTon: '0.016' },
      { id: 'SKU-16-5KG', box_weight_kg: '16.500' },
      '订单吨数',
      '订单箱数',
    )).toThrow('订单吨数必须符合整箱')
    const smallBoxProduct = { id: 'SKU-0-4KG', box_weight_kg: '0.400' }
    expect(() => resolveProductQuantity({ qtyTon: '0.001' }, smallBoxProduct, '订单吨数', '订单箱数'))
      .toThrow('订单吨数对应多个可能箱数，请明确填写订单箱数')
    expect(resolveProductQuantity(
      { qtyTon: '0.001', boxQty: 2 },
      smallBoxProduct,
      '订单吨数',
      '订单箱数',
    )).toMatchObject({ qtyTon: '0.001', boxQty: 2 })
  })

  it('allocates aggregate scale-3 rounding by largest remainder with stable ties', () => {
    expect(allocateRoundedProductQuantities(
      [1, 1],
      { id: 'SKU-16-5KG', box_weight_kg: '16.500' },
      '大仓拆分量',
      '大仓拆分箱数',
    )).toEqual([
      { qtyTon: '0.017', boxQty: 1, roundedFromBoxQty: true },
      { qtyTon: '0.016', boxQty: 1, roundedFromBoxQty: true },
    ])
    expect(allocateRoundedProductQuantities(
      [1, 2],
      { id: 'SKU-16-4KG', box_weight_kg: '16.400' },
      '大仓拆分量',
      '大仓拆分箱数',
    )).toEqual([
      { qtyTon: '0.016', boxQty: 1, roundedFromBoxQty: true },
      { qtyTon: '0.033', boxQty: 2, roundedFromBoxQty: true },
    ])
  })

  it('rejects non-whole boxes, mismatched explicit quantities, and int32 overflow', () => {
    expect(() => resolveProductQuantity({ qtyTon: '0.013' }, twelveKgProduct, '订单吨数', '订单箱数')).toThrow('订单吨数必须符合整箱')
    expect(() => resolveProductQuantity({ qtyTon: '0.024', boxQty: 1 }, twelveKgProduct, '订单吨数', '订单箱数')).toThrow('订单吨数与箱数不一致')
    expect(() => resolveProductQuantity({ boxQty: 2_147_483_648 }, twelveKgProduct, '订单吨数', '订单箱数')).toThrow('订单箱数不能超过 2147483647')
  })
})

describe('distributeBoxesByRatio', () => {
  it('uses largest remainder so allocated boxes still add to the plan total', () => {
    expect(distributeBoxesByRatio(1000, [
      { key: 'WH-001', ratioPct: '19.05' },
      { key: 'WH-007', ratioPct: '4.76' },
      { key: 'WH-002', ratioPct: '23.81' },
      { key: 'WH-004', ratioPct: '33.33' },
      { key: 'WH-005', ratioPct: '14.29' },
      { key: 'WH-003', ratioPct: '4.76' },
    ]).reduce((sum, row) => sum + row.boxes, 0)).toBe(1000)
  })

  it('rejects a template whose ratios do not total 100%', () => {
    expect(() => distributeBoxesByRatio(10, [
      { key: 'WH-001', ratioPct: '60' },
      { key: 'WH-002', ratioPct: '30' },
    ])).toThrow('分摊模板比例合计必须等于 100%')
  })
})
