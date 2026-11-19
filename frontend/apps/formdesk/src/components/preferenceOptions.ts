import type { MasterDataSet } from '../../shared/types'
import { getProductInternalName } from '../../shared/productDisplay'
import { directFolioId, isDirectFolioRecord, directFolioLabel, directFolioProductOptions } from './folioSelectionOptions'
import type { FolioCatalogPayload } from './folioCatalog'
import { folioPreferenceKeys, localPreferenceKeys, type PreferenceResource } from './masterDataPreferences'

export type PreferenceOption = { keys: string[]; label: string }
export function preferenceOptions(resource: PreferenceResource, masterData: MasterDataSet, catalog?: FolioCatalogPayload | null): PreferenceOption[] {
  const options = masterData[resource].map(record => ({
    keys: localPreferenceKeys(record.id, catalog),
    label: ('contractNumber' in record ? record.contractNumber : 'officialName' in record ? [getProductInternalName(record), record.specification].filter(Boolean).join('，') : 'warehouseName' in record ? record.warehouseName || record.destinationName : record.name) || '未命名资料',
  }))
  if (resource === 'contracts' || !catalog) return options
  if (resource === 'products') return [...options, ...directFolioProductOptions(catalog).map(option => ({ keys: folioPreferenceKeys(directFolioId('products', option.value)!, catalog), label: option.label }))]
  return [...options, ...catalog.records.filter(record => isDirectFolioRecord(resource, record) && !catalog.boundRecordIds.includes(record.id))
    .map(record => ({ keys: [`folio:${record.id}`], label: directFolioLabel(resource, record) }))]
}
