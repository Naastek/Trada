import { describe, expect, it } from 'vitest'

import { emptyMasterDataPreferenceHiddenKeys, masterDataPreferenceResources } from './repositoryPreferenceModel.js'

describe('repository preference model', () => {
  it('preserves the master-data preference resource order', () => {
    expect([...masterDataPreferenceResources]).toEqual([
      'customers',
      'serviceCompanies',
      'upstreamCompanies',
      'products',
      'contracts',
      'warehouses',
    ])
    expect(Object.keys(emptyMasterDataPreferenceHiddenKeys())).toEqual([...masterDataPreferenceResources])
  })

  it('creates fresh arrays for each resource and each call', () => {
    const first = emptyMasterDataPreferenceHiddenKeys()
    const second = emptyMasterDataPreferenceHiddenKeys()
    expect(first).not.toBe(second)
    for (const resource of masterDataPreferenceResources) {
      expect(first[resource]).toEqual([])
      expect(second[resource]).toEqual([])
      expect(first[resource]).not.toBe(second[resource])
    }
    for (let index = 0; index < masterDataPreferenceResources.length; index += 1) {
      for (let other = index + 1; other < masterDataPreferenceResources.length; other += 1) {
        expect(first[masterDataPreferenceResources[index]]).not.toBe(first[masterDataPreferenceResources[other]])
      }
    }
    first.customers.push('local:example')
    expect(first.serviceCompanies).toEqual([])
    expect(second.customers).toEqual([])
  })
})
