import { describe, expect, it } from 'vitest'
import { FEISHU_SETTINGS_ELEMENT_ID, FEISHU_SETTINGS_SECTION, feishuSettingsSearchUpdates, readSettingsSection } from './settingsQuery'

describe('settings query', () => {
  it('keeps the Feishu connection location in the URL', () => {
    expect(feishuSettingsSearchUpdates()).toEqual({ view: 'settings', section: 'feishu' })
    expect(readSettingsSection('?view=settings&section=feishu')).toBe(FEISHU_SETTINGS_SECTION)
    expect(readSettingsSection('?view=settings&section=unknown')).toBeNull()
    expect(FEISHU_SETTINGS_ELEMENT_ID).toBe('stoka-settings-feishu')
  })
})
