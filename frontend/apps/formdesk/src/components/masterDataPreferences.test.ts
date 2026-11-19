import { describe, it, expect } from 'vitest'
import { emptyHiddenKeys, isPreferenceVisible, localPreferenceKeys, parseHiddenKeys } from './masterDataPreferences'
import { preferenceOptions } from './preferenceOptions'
import type { MasterDataSet } from '../../shared/types'

describe('personal display preference identities', () => {
  it('keeps a hidden Folio SKU hidden after local binding and does not hide sibling SKUs', () => {
    const hidden = { ...emptyHiddenKeys(), products: ['folio:sku-a'] }
    const catalog = { records: [], boundRecordIds: ['sku-a'], bindings: [{ folioRecordId: 'sku-a', sourceRecordId: 'local-a' }] }
    expect(isPreferenceVisible(hidden, 'products', localPreferenceKeys('local-a', catalog))).toBe(false)
    expect(isPreferenceVisible(hidden, 'products', localPreferenceKeys('local-b', catalog))).toBe(true)
    expect(isPreferenceVisible(hidden, 'customers', ['local:local-a'])).toBe(true)
  })
  it('offers each unbound SKU and only one entry for the bound SKU', () => {
    const data: MasterDataSet = { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [{id:'local-a',officialName:'合成产品',aliasName:'',unit:'箱',specification:'1kg',requiresContract:false}], contracts: [], warehouses: [] }
    const catalog = { records: [
      {id:'product-a',kind:'products',version:1,availability:'available',fields:{产品名称:'合成产品'}},
      {id:'sku-a',kind:'skus',version:1,availability:'available',fields:{所属产品:['product-a'],规格名称:'1kg'}},
      {id:'sku-b',kind:'skus',version:1,availability:'available',fields:{所属产品:['product-a'],规格名称:'2kg'}},
    ], boundRecordIds:['sku-a'], bindings:[{folioRecordId:'sku-a',sourceRecordId:'local-a'}] }
    const options = preferenceOptions('products', data, catalog)
    expect(options).toHaveLength(2)
    expect(options[0].keys).toEqual(['local:local-a','folio:sku-a'])
    expect(options[1].keys).toEqual(['folio:sku-b'])
  })
  it('uses the full names for independent products and honors old SKU preferences', () => {
    const data: MasterDataSet = { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] }
    const catalog = { records: [
      { id: 'p16', kind: 'products', version: 4, availability: 'available', legacySkuRecordIds: ['s16'], fields: { 产品名称: '黄维艺', 产品全名: '黄维艺 16KG/箱', 规格名称: '16KG/箱' } },
      { id: 'p8', kind: 'products', version: 4, availability: 'available', legacySkuRecordIds: ['s8'], fields: { 产品名称: '黄维艺', 产品全名: '黄维艺 8KG/箱', 规格名称: '8KG/箱' } },
    ], boundRecordIds: [] }
    const options = preferenceOptions('products', data, catalog)
    expect(options).toEqual([
      { keys: ['folio:p16', 'folio:s16'], label: '黄维艺 16KG/箱（共同资料）' },
      { keys: ['folio:p8', 'folio:s8'], label: '黄维艺 8KG/箱（共同资料）' },
    ])
    const hidden = { ...emptyHiddenKeys(), products: ['folio:s16'] }
    expect(options.filter(option => isPreferenceVisible(hidden, 'products', option.keys))).toEqual([options[1]])
    expect(localPreferenceKeys('local16', { ...catalog, bindings: [{ folioRecordId: 'p16', sourceRecordId: 'local16' }] }))
      .toEqual(['local:local16', 'folio:p16', 'folio:s16'])
  })
  it('rejects unavailable preference responses rather than claiming defaults were loaded', () => {
    expect(() => parseHiddenKeys({})).toThrow()
    expect(parseHiddenKeys({hiddenKeys:emptyHiddenKeys()})).toEqual(emptyHiddenKeys())
  })
})
