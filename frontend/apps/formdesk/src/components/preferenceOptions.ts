import type { MasterDataSet } from '../../shared/types'
import { getProductInternalName } from '../../shared/productDisplay'
import { localPreferenceKeys, type PreferenceResource } from './masterDataPreferences'

export type PreferenceOption = { keys: string[]; label: string }

export function preferenceOptions(resource: PreferenceResource, masterData: MasterDataSet): PreferenceOption[] {
  return masterData[resource].map((record) => ({
    keys: localPreferenceKeys(record.id),
    label:
      ('contractNumber' in record
        ? record.contractNumber
        : 'officialName' in record
          ? [getProductInternalName(record), record.specification].filter(Boolean).join('，')
          : 'warehouseName' in record
            ? record.warehouseName || record.destinationName
            : record.name) || '未命名资料',
  }))
}
