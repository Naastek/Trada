import { describe, expect, it } from 'vitest'
import { allocateRoundedProductQuantities, resolveProductQuantity } from './productQuantity.js'

describe('resolveProductQuantity', () => {
  const twelveKgProduct = { id: 'SKU-12KG', box_weight_kg: '12.000' }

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
