import { describe, expect, it } from 'vitest'
import { FEISHU_SETTINGS_ELEMENT_ID, FEISHU_SETTINGS_PANELS, FEISHU_SETTINGS_SECTION, feishuSettingsSearchUpdates, readFeishuSettingsPanel, readSettingsSection } from './settingsQuery'

describe('settings query', () => {
  it('keeps the Feishu connection location in the URL', () => {
    expect(feishuSettingsSearchUpdates()).toEqual({ view: 'settings', section: 'feishu', panel: null })
    expect(feishuSettingsSearchUpdates('plan-mapping')).toEqual({ view: 'settings', section: 'feishu', panel: 'plan-mapping' })
    expect(readSettingsSection('?view=settings&section=feishu')).toBe(FEISHU_SETTINGS_SECTION)
    expect(readFeishuSettingsPanel('?view=settings&section=feishu&panel=plan-mapping')).toBe('plan-mapping')
    expect(readFeishuSettingsPanel('?view=settings&section=feishu&panel=unknown')).toBeNull()
    expect(readSettingsSection('?view=settings&section=unknown')).toBeNull()
    expect(FEISHU_SETTINGS_ELEMENT_ID).toBe('stoka-settings-feishu')
    expect(FEISHU_SETTINGS_PANELS).toEqual(['credentials', 'tables', 'plan-mapping', 'order-mapping'])
  })
})
