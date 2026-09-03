import { describe, expect, it } from 'vitest'
import {
  capabilityStatusForTable,
  maskSecret,
  overallCapabilityStatus,
  parseFieldMapping,
} from './feishuBitableContract.js'

describe('feishu bitable contract honesty', () => {
  it('never marks mock mode as connected', () => {
    expect(capabilityStatusForTable({
      mode: 'mock',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('pending_verification')
  })

  it('keeps live tables unconfigured until credentials and table ids exist', () => {
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: false,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('unconfigured')
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: false,
      mappingComplete: true,
      lastReadAt: null,
      lastError: null,
    })).toBe('unconfigured')
  })

  it('marks live tables connected only after a successful read and complete mapping', () => {
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: true,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('connected')
    expect(capabilityStatusForTable({
      mode: 'live',
      credentialsConfigured: true,
      tableConfigured: true,
      mappingComplete: false,
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastError: null,
    })).toBe('pending_verification')
  })

  it('treats a plans-only live setup as connected when the configured table is connected', () => {
    const connectedPlan = {
      configured: true,
      tableId: 'tblPlans',
      tableName: '客户计划',
      fieldMappingComplete: true,
      missingFieldLabels: [],
      lastReadAt: '2026-09-03T00:00:00.000Z',
      lastReadRecordCount: 1,
      lastError: null,
      capabilityStatus: 'connected' as const,
    }
    const unconfiguredOrder = {
      configured: false,
      tableId: null,
      tableName: null,
      fieldMappingComplete: false,
      missingFieldLabels: ['客户'],
      lastReadAt: null,
      lastReadRecordCount: null,
      lastError: null,
      capabilityStatus: 'unconfigured' as const,
    }
    expect(overallCapabilityStatus({ plans: connectedPlan, orders: unconfiguredOrder })).toBe('connected')
    expect(overallCapabilityStatus({
      plans: { ...connectedPlan, configured: false, capabilityStatus: 'unconfigured' },
      orders: unconfiguredOrder,
    })).toBe('unconfigured')
  })

  it('masks secrets and fills default field labels', () => {
    expect(maskSecret('cli_a1b2c3d4e5f6')).toBe('cl****f6')
    expect(parseFieldMapping(null).plans.customer).toBe('客户')
    expect(parseFieldMapping({ plans: { customer: ' 客户名称 ' } }).plans.customer).toBe('客户名称')
  })
})
