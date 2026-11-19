import { createContext, useContext } from 'react'
import type { MasterDataResourceName } from '../../shared/types'
import type { FolioCatalogPayload } from './folioCatalog'

export const preferenceResources = ['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'contracts', 'warehouses'] as const
export type PreferenceResource = MasterDataResourceName
export type HiddenKeys = Record<PreferenceResource, string[]>
export function emptyHiddenKeys(): HiddenKeys {
  return { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] }
}
export function parseHiddenKeys(value: unknown): HiddenKeys {
  const hidden = (value as { hiddenKeys?: HiddenKeys } | null)?.hiddenKeys
  if (!hidden || preferenceResources.some(resource => !Array.isArray(hidden[resource]) || hidden[resource].some(key => typeof key !== 'string'))) {
    throw new Error('显示偏好加载失败，请重试。')
  }
  return hidden
}

export function folioPreferenceKeys(id: string, catalog?: FolioCatalogPayload | null): string[] {
  const record = catalog?.records.find(item => item.id === id)
  return [id, ...(record?.legacySkuRecordIds ?? [])].map(recordId => `folio:${recordId}`)
}

export function localPreferenceKeys(id: string, catalog?: FolioCatalogPayload | null): string[] {
  return [`local:${id}`, ...(catalog?.bindings ?? [])
    .filter(binding => binding.sourceRecordId === id)
    .flatMap(binding => folioPreferenceKeys(binding.folioRecordId, catalog))]
}
export function isPreferenceVisible(hidden: HiddenKeys, resource: PreferenceResource, keys: string[]): boolean {
  return !keys.some(key => hidden[resource].includes(key))
}
export type PreferencesState = {
  options?: Record<PreferenceResource, Array<{ keys: string[]; label: string }>>
  hiddenKeys: HiddenKeys
  loading: boolean
  error: string
  saving: boolean
  canManage?: boolean
  readOnly?: boolean
  showAll: boolean
  setShowAll: (value: boolean) => void
  reload: () => void
  setVisible: (resource: PreferenceResource, keys: string[], visible: boolean) => Promise<void>
}
export const MasterDataPreferencesContext = createContext<PreferencesState>({
  hiddenKeys: emptyHiddenKeys(), loading: false, error: '', saving: false, showAll: false,
  setShowAll: () => undefined, reload: () => undefined, setVisible: async () => undefined,
})
export function useMasterDataPreferences() { return useContext(MasterDataPreferencesContext) }
