import { describe, expect, it } from 'vitest'
import type { Product } from '../types'
import { productSpec, ton } from './format'

describe('business quantity formatting', () => {
  it('keeps up to three meaningful ton decimals instead of rounding to whole tons', () => {
    expect(ton('0.012')).toBe('0.012')
    expect(ton('0.017')).toBe('0.017')
    expect(ton('0.149')).toBe('0.149')
    expect(ton('0.500')).toBe('0.5')
    expect(ton('1234.567')).toBe('1,234.567')
  })

  it('derives the displayed boxes-per-ton rate from box weight', () => {
    const product = {
      id: 'SKU-12KG',
      product_code: 'SKU-12KG',
      product_name: '十二公斤产品',
      product_family: '测试',
      specification: '12kg/箱',
      box_weight_kg: '12.000',
      box_conversion_rate: '999.000',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    } satisfies Product
    expect(productSpec(product)).toContain('83.333 箱/吨')
    expect(productSpec(product)).not.toContain('999')
  })
})
