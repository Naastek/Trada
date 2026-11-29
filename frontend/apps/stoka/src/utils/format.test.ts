import { describe, expect, it } from 'vitest'
import { emptyData, type Product } from '../types'
import { activeProducts, customerProducts, displayDate, percent, productSpec, ton } from './format'

describe('business quantity formatting', () => {
  it('excludes pending records from operational product choices even with a stale binding', () => {
    const ready = { id: 'READY', status: 'active' } as Product
    const pending = { id: 'PENDING', status: 'active', storage_state: 'pending' } as Product
    const data = { ...emptyData, products: [ready, pending], bindings: [
      { id: 'B1', customer_id: 'C1', product_id: 'READY' },
      { id: 'B2', customer_id: 'C1', product_id: 'PENDING' },
    ] }
    expect(activeProducts(data)).toEqual([ready])
    expect(customerProducts(data, 'C1')).toEqual([ready])
  })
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

  it('uses em dash for missing values and formats percentages consistently', () => {
    expect(displayDate('')).toBe('—')
    expect(percent(null)).toBe('—')
    expect(percent(85.25, 1)).toBe('85.3%')
    expect(percent(120, 2)).toBe('120%')
  })
})
