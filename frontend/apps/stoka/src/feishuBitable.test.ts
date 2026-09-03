import { describe, expect, it } from 'vitest'
import { displayFeishuCapability, fallbackUnconfiguredStatus, isFeishuBitablePublicStatus } from './feishuBitable'

describe('feishu bitable UI contract', () => {
  it('never displays mock mode as connected', () => {
    const status = fallbackUnconfiguredStatus()
    expect(displayFeishuCapability({ ...status, mode: 'mock', capabilityStatus: 'unconfigured' })).toBe('unconfigured')
    expect(displayFeishuCapability({ ...status, mode: 'mock', capabilityStatus: 'connected' })).toBe('pending_verification')
    expect(displayFeishuCapability({ ...status, mode: 'live', capabilityStatus: 'connected' })).toBe('connected')
  })

  it('rejects incomplete payloads so the UI cannot treat them as connected', () => {
    expect(isFeishuBitablePublicStatus({ ok: true })).toBe(false)
    expect(isFeishuBitablePublicStatus({ rows: [] })).toBe(false)
    expect(isFeishuBitablePublicStatus({
      ...fallbackUnconfiguredStatus(),
      capabilityStatus: 'connected',
      mode: 'live',
    })).toBe(true)
  })
})
