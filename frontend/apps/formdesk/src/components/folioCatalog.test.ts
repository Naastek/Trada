import { describe, expect, it } from 'vitest'
import {
  emptyFolioCatalog,
  folioCodeLabel,
  folioCreateKind,
  folioDisplay,
  folioGroupName,
  folioRecordForLocalId,
  parseFolioCatalog,
} from './folioCatalog'

describe('folioCatalog', () => {
  it('uses the exact SKU code regardless of product/SKU mapping order and never guesses ambiguous bindings', () => {
    const product = { id: 'p', kind: 'products', version: 2, availability: 'available', code: 'P-1', fields: {} }
    const sku = { ...product, id: 's', kind: 'skus', code: 'S-1' }
    const bindings = [product, sku].map(record => ({ sourceRecordId: 'local', folioRecordId: record.id }))
    for (const ordered of [bindings, [...bindings].reverse()]) {
      expect(folioRecordForLocalId({ records: [product, sku], bindings: ordered, boundRecordIds: ['p', 's'] }, 'local', 'products')?.code).toBe('S-1')
    }
    expect(folioRecordForLocalId({ records: [sku, { ...sku, id: 's2' }], bindings: [...bindings, { sourceRecordId: 'local', folioRecordId: 's2' }], boundRecordIds: [] }, 'local', 'products')).toBeUndefined()
  })

  it('maps FormDesk views onto Folio kinds, not Richer', () => {
    expect(folioCreateKind).toEqual({
      customers: 'entities',
      serviceCompanies: 'entities',
      upstreamCompanies: 'entities',
      products: 'products',
      warehouses: 'locations',
    })
  })

  it('keeps a pending target selectable without treating its Folio fields or code as active', () => {
    const pending = parseFolioCatalog({
      records: [{ id: 'group-pending', kind: 'groups', version: 5, availability: 'available', code: 'GRP-005', fields: { 集团名称: '升版名称' } }],
      boundRecordIds: [],
      bindings: [],
      pendingBindings: [{ folioRecordId: 'group-pending', sourceRecordId: 'legacy-customer' }],
      unmappedSourceIds: ['legacy-customer'],
    })

    expect(folioRecordForLocalId(pending, 'legacy-customer', 'groups')).toBeUndefined()
    expect(folioCodeLabel(undefined, pending.unmappedSourceIds?.includes('legacy-customer'))).toBe('待关联 Folio')
    expect(pending.records).toContainEqual(expect.objectContaining({ id: 'group-pending', version: 5 }))
  })

  it('parses catalog payloads and resolves local bindings', () => {
    const parsed = parseFolioCatalog({
      records: [
        { id: 'g1', kind: 'groups', version: 1, availability: 'available', code: 'G-1', fields: { 集团名称: '塔斯汀集团' } },
        { id: 'loc1', kind: 'locations', version: 1, availability: 'available', code: null, fields: { 所属集团: ['g1'] } },
      ],
      boundRecordIds: ['loc1'],
      bindings: [{ folioRecordId: 'loc1', sourceRecordId: 'warehouse-xuzhou' }],
      pendingBindings: [{ folioRecordId: 'group-pending', sourceRecordId: 'legacy-customer' }],
      unmappedSourceIds: ['legacy-customer'],
    })
    expect(folioRecordForLocalId(parsed, 'warehouse-xuzhou', 'locations')?.id).toBe('loc1')
    expect(folioGroupName(parsed.records, ['g1'])).toBe('塔斯汀集团')
    expect(folioCodeLabel(parsed.records[0])).toBe('G-1')
    expect(folioCodeLabel(parsed.records[1])).toBe('编号异常')
    expect(folioCodeLabel(undefined)).toBe('/')
    expect(folioCodeLabel(undefined, parsed.unmappedSourceIds?.includes('legacy-customer'))).toBe('待关联 Folio')
    expect(folioCodeLabel(parsed.records[0], true)).toBe('待关联 Folio')
    expect(parsed.pendingBindings).toEqual([{ folioRecordId: 'group-pending', sourceRecordId: 'legacy-customer' }])
    expect(folioDisplay('', '徐州')).toBe('徐州')
    expect(parseFolioCatalog(null)).toEqual(emptyFolioCatalog())
  })
})
