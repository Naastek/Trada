import { describe, it, expect } from 'vitest'
import { emptyHiddenKeys, isPreferenceVisible, localPreferenceKeys, parseHiddenKeys } from './masterDataPreferences'
import { preferenceOptions } from './preferenceOptions'
import type { MasterDataSet } from '../../shared/types'

describe('personal display preference identities', () => {
  it('honors both local:<uuid> and folio:<uuid> hidden keys for a Folio record', () => {
    const hidden = { ...emptyHiddenKeys(), products: ['folio:prod-a'] }
    expect(isPreferenceVisible(hidden, 'products', localPreferenceKeys('prod-a'))).toBe(false)
    expect(isPreferenceVisible(hidden, 'products', localPreferenceKeys('prod-b'))).toBe(true)
    expect(isPreferenceVisible(hidden, 'customers', ['local:prod-a'])).toBe(true)
  })

  it('builds preference options directly from core masterData without legacy catalog overlays', () => {
    const data: MasterDataSet = {
      customers: [],
      serviceCompanies: [],
      upstreamCompanies: [],
      products: [
        { id: 'prod-a', officialName: '合成产品', aliasName: '', unit: '箱', specification: '1kg', requiresContract: false },
        { id: 'prod-b', officialName: '合成产品', aliasName: '简称B', unit: '箱', specification: '2kg', requiresContract: false },
      ],
      contracts: [],
      warehouses: [],
    }
    const options = preferenceOptions('products', data)
    expect(options).toEqual([
      { keys: ['local:prod-a', 'folio:prod-a'], label: '合成产品，1kg' },
      { keys: ['local:prod-b', 'folio:prod-b'], label: '简称B（合成产品），2kg' },
    ])
  })

  it('rejects unavailable preference responses rather than claiming defaults were loaded', () => {
    expect(() => parseHiddenKeys({})).toThrow()
    expect(parseHiddenKeys({ hiddenKeys: emptyHiddenKeys() })).toEqual(emptyHiddenKeys())
  })
})
