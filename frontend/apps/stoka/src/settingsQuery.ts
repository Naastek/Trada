import { readAllowedSearchParam, replaceSearchParams, type SearchParamUpdates } from '@trada/shared/navigationState'

export const STOKA_SETTINGS_SECTIONS = ['preferences', 'admin', 'feishu', 'guide'] as const
export type StokaSettingsSection = (typeof STOKA_SETTINGS_SECTIONS)[number]

export const FEISHU_SETTINGS_SECTION = 'feishu' as const
export const FEISHU_SETTINGS_ELEMENT_ID = 'stoka-settings-feishu'

export function readSettingsSection(search?: string): StokaSettingsSection | null {
  return readAllowedSearchParam('section', STOKA_SETTINGS_SECTIONS, search)
}

export function feishuSettingsSearchUpdates(): SearchParamUpdates {
  return { view: 'settings', section: FEISHU_SETTINGS_SECTION }
}

export function replaceSettingsSection(section: StokaSettingsSection | null) {
  replaceSearchParams({ section })
}

export function openFeishuBitableSettings() {
  replaceSearchParams(feishuSettingsSearchUpdates())
}
