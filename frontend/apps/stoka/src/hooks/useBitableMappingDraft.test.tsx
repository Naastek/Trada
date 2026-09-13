// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ORDER_MAPPING_FIELDS, PLAN_MAPPING_FIELDS } from '../feishuBitable'
import { useBitableMappingDraft } from './useBitableMappingDraft'

describe('source table mapping drafts', () => {
  it('invalidates only the changed identity column, then clears all identities when changing source table', () => {
    const { result } = renderHook(() => useBitableMappingDraft(PLAN_MAPPING_FIELDS))
    act(() => result.current[1].restore({
      tableId: 'first', mapping: { product: '产品', customer: '客户', warehouse: '仓库' },
      productMapping: { 薯条: 'sku-1' }, customerMapping: { 客户甲: 'customer-1' }, warehouseMapping: { 港口: 'warehouse-1' },
    }, ['产品', '客户', '仓库']))
    act(() => result.current[1].selectField('product', '新产品'))
    expect(result.current[0].productMapping).toEqual({})
    expect(result.current[0].customerMapping).toEqual({ 客户甲: 'customer-1' })
    expect(result.current[0].warehouseMapping).toEqual({ 港口: 'warehouse-1' })
    act(() => result.current[1].selectTable('second', ['客户']))
    expect(result.current[0]).toEqual({
      tableId: 'second', mapping: { product: '', customer: '客户', warehouse: '', planDate: '', quantity: '' },
      productMapping: {}, customerMapping: {}, warehouseMapping: {},
    })
  })

  it('keeps plan and order edits independent and preserves explicit order selections during inheritance', () => {
    const { result } = renderHook(() => ({
      plan: useBitableMappingDraft(PLAN_MAPPING_FIELDS), order: useBitableMappingDraft(ORDER_MAPPING_FIELDS),
    }))
    act(() => {
      result.current.plan[1].mapEntity('product', '薯条', 'sku-plan')
      result.current.plan[1].mapEntity('product', '起酥油', 'sku-oil')
      result.current.order[1].mapEntity('product', '薯条', 'sku-order')
    })
    act(() => result.current.order[1].inheritEntities('product', result.current.plan[0].productMapping))
    expect(result.current.order[0].productMapping).toEqual({ 薯条: 'sku-order', 起酥油: 'sku-oil' })
    act(() => result.current.plan[1].selectTable('new-plan'))
    expect(result.current.order[0].productMapping).toEqual({ 薯条: 'sku-order', 起酥油: 'sku-oil' })
  })

  it('restores the locator without discarding mapping edits or aliasing a server snapshot', () => {
    const { result } = renderHook(() => useBitableMappingDraft(PLAN_MAPPING_FIELDS))
    const productMapping = { 薯条: 'sku-1' }
    act(() => result.current[1].restore({
      tableId: 'saved', mapping: { product: '产品' }, productMapping, customerMapping: {}, warehouseMapping: {},
    }, []))
    productMapping.薯条 = 'changed-outside'
    act(() => result.current[1].restoreTableId('restored'))
    expect(result.current[0].productMapping).toEqual({ 薯条: 'sku-1' })
    act(() => result.current[1].suggestTableId('hint'))
    expect(result.current[0].tableId).toBe('restored')
  })
})
