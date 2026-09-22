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
  it('rejects unavailable preference responses rather than claiming defaults were loaded', () => {
    expect(() => parseHiddenKeys({})).toThrow()
    expect(parseHiddenKeys({hiddenKeys:emptyHiddenKeys()})).toEqual(emptyHiddenKeys())
  })
})
