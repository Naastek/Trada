import { readAllowedSearchParam, replaceSearchParams, type SearchParamUpdates } from '@trada/shared/navigationState'

export const STOKA_SETTINGS_SECTIONS = ['preferences', 'parameters', 'feishu', 'backups', 'guide'] as const
export type StokaSettingsSection = (typeof STOKA_SETTINGS_SECTIONS)[number]

export const FEISHU_SETTINGS_SECTION = 'feishu' as const
export const FEISHU_SETTINGS_ELEMENT_ID = 'stoka-settings-feishu'
export const FEISHU_SETTINGS_PANELS = ['credentials', 'tables', 'plan-mapping', 'order-mapping'] as const
export type FeishuSettingsPanel = (typeof FEISHU_SETTINGS_PANELS)[number]

export function readSettingsSection(search?: string): StokaSettingsSection | null {
  const section = readAllowedSearchParam('section', [...STOKA_SETTINGS_SECTIONS, 'admin'] as const, search)
  return section === 'admin' ? 'parameters' : section
}

export function readFeishuSettingsPanel(search?: string): FeishuSettingsPanel | null {
  return readAllowedSearchParam('panel', FEISHU_SETTINGS_PANELS, search)
}

export function feishuSettingsSearchUpdates(panel: FeishuSettingsPanel | null = null): SearchParamUpdates {
  return { view: 'settings', section: FEISHU_SETTINGS_SECTION, panel }
}

export function replaceSettingsSection(section: StokaSettingsSection | null) {
  replaceSearchParams(section === 'feishu' ? { section } : { section, panel: null })
}

export function openFeishuBitableSettings() {
  replaceSearchParams(feishuSettingsSearchUpdates())
}

export function openFeishuSettingsPanel(panel: FeishuSettingsPanel) {
  replaceSearchParams(feishuSettingsSearchUpdates(panel))
}

export function closeFeishuSettingsPanel() {
  replaceSearchParams({ panel: null })
}
