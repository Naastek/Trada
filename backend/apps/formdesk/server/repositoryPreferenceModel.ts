import type { MasterDataResourceName } from '../shared/types.js'

export const masterDataPreferenceResources = [
  'customers',
  'serviceCompanies',
  'upstreamCompanies',
  'products',
  'contracts',
  'warehouses',
] as const satisfies readonly MasterDataResourceName[]

export function emptyMasterDataPreferenceHiddenKeys(): Record<MasterDataResourceName, string[]> {
  return {
    customers: [],
    serviceCompanies: [],
    upstreamCompanies: [],
    products: [],
    contracts: [],
    warehouses: [],
  }
}
