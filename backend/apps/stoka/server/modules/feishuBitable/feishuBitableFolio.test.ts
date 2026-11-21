import { describe, expect, it, vi } from 'vitest'
import { FOLIO_SYNC_FIELDS } from './feishuBitableContract.js'
import { loadFolioNumbers } from './feishuBitableFolio.js'

const mapping = { ...FOLIO_SYNC_FIELDS, arrivalDate: '日期', quantity: '箱数', remark: '备注' }
const records = [
  { id: 'one', code: 'FOL-L-000061', kind: 'locations', availability: 'available', fields: { 仓库名称: '同名仓' } },
  { id: 'two', code: 'FL-000062', kind: 'locations', availability: 'available', fields: { 仓库名称: '同名仓' } },
  { id: 'dc', code: 'FOL-L-000063', kind: 'locations', availability: 'available' },
  { id: 'archived', code: 'FOL-L-000064', kind: 'locations', availability: 'archived' },
  { id: 'group', code: 'group-number', kind: 'groups', availability: 'available' },
  { id: 'product', code: 'product-number', kind: 'products', availability: 'available' },
]
const mappings = [
  { recordId: 'one', sourceTable: 'warehouses', sourceRecordId: 'existing-warehouse-1' },
  { recordId: 'two', sourceTable: 'warehouses', sourceRecordId: 'existing-warehouse-2' },
  { recordId: 'group', sourceTable: 'customers', sourceRecordId: 'existing-customer' },
  { recordId: 'product', sourceTable: 'products', sourceRecordId: 'existing-sku' },
]

describe('Folio number resolution', () => {
  it('retains local identity with same-name warehouses and on rename', async () => {
    const resolve = await loadFolioNumbers(async () => ({ records, mappings }), mapping)
    expect(resolve?.('warehouse', 'FOL-L-000061')).toBe('existing-warehouse-1')
    expect(resolve?.('warehouse', 'FOL-L-000062')).toBe('existing-warehouse-2')
    expect(resolve?.('warehouse', 'FL-000061')).toBe('existing-warehouse-1')
    expect(resolve?.('warehouse', 'FL-000062')).toBe('existing-warehouse-2')
    expect(resolve?.('customer', 'group-number')).toBe('existing-customer')
    expect(resolve?.('product', 'product-number')).toBe('existing-sku')
    const renamed = await loadFolioNumbers(async () => ({
      records: records.map(record => record.id === 'one' ? { ...record, fields: { 仓库名称: '新名称' } } : record),
      mappings,
    }), mapping)
    expect(renamed?.('warehouse', 'FOL-L-000061')).toBe('existing-warehouse-1')
  })

  it('uses the original product binding when reassigned suffixes overlap', async () => {
    const products = [
      { ...records[5], code: 'FP-000008', previousProductCode: 'FOL-P-000006' },
      { ...records[5], id: 'other-product', code: 'FP-000006', previousProductCode: 'FOL-P-000007' },
    ]
    const resolve = (await loadFolioNumbers(async () => ({ records: products, mappings: [
      mappings[3], { recordId: 'other-product', sourceTable: 'products', sourceRecordId: 'other-sku' },
    ] }), mapping))!
    expect(resolve('product', 'FP-000008')).toBe('existing-sku')
    expect(resolve('product', 'FOL-P-000006')).toBe('existing-sku')
    expect(resolve('product', 'FP-000006')).toBe('other-sku')
  })

  it('keeps the same customer binding while plans and contracts switch to the native group number', async () => {
    const group = { ...records[4], code: 'FG-000001', previousGroupCode: 'FOL-G-000001' }
    const resolve = (await loadFolioNumbers(async () => ({ records: [group], mappings: [mappings[2]] }), mapping))!
    expect(resolve('customer', 'FOL-G-000001')).toBe('existing-customer')
    expect(resolve('customer', 'FG-000001')).toBe('existing-customer')
  })

  it('rejects unresolved, archived, ambiguous and wrong-kind numbers', async () => {
    const resolve = (await loadFolioNumbers(async () => ({ records: [...records, { ...records[1], id: 'conflict', code: 'FOL-L-000062' }], mappings }), mapping))!
    for (const input of ['', 'SHANGHAI', 'FOL-L-000062', 'FOL-L-000063', 'FOL-L-000064', 'group-number']) {
      expect(() => resolve('warehouse', input)).toThrow()
    }
  })

  it('leaves explicitly mapped legacy sources independent of Folio availability', async () => {
    const read = vi.fn()
    await expect(loadFolioNumbers(read, { ...mapping, customer: '客户', warehouse: '仓库', product: '产品' })).resolves.toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })
})
