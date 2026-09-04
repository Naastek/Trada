// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fallbackUnconfiguredStatus, PLAN_MAPPING_FIELDS } from './feishuBitable'
import {
  buildFeishuSettingsDraft,
  feishuSettingsDraftStorageKey,
  readFeishuSettingsDraft,
  sanitizeFeishuSettingsDraft,
  writeFeishuSettingsDraft,
} from './feishuBitableDraft'

const ownerId = 'USER-001'

function stubLocalStorage() {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      },
    },
  })
}

describe('feishu settings draft', () => {
  beforeEach(() => {
    stubLocalStorage()
  })

  it('strips secrets before a draft can be stored', () => {
    const sanitized = sanitizeFeishuSettingsDraft({
      appId: 'cli_draft',
      appSecret: 'super-secret',
      app_secret: 'also-secret',
      secret: 'nope',
      planTableId: 'tblPlans',
      updatedAt: '2026-09-03T12:00:00.000Z',
    })

    expect(sanitized).toEqual({
      appId: 'cli_draft',
      planTableId: 'tblPlans',
      updatedAt: '2026-09-03T12:00:00.000Z',
    })
    expect(JSON.stringify(sanitized)).not.toMatch(/secret/i)
  })

  it('only keeps unfinished values that differ from the saved status', () => {
    const status = fallbackUnconfiguredStatus()
    const draft = buildFeishuSettingsDraft({
      status: { ...status, appId: 'cli_saved' },
      appId: 'cli_saved',
      bitableAppToken: '',
      planTableId: 'tblPlans',
      orderTableId: '',
      planMapping: { customer: '客户名称' },
      orderMapping: {},
    })

    expect(draft?.appId).toBeUndefined()
    expect(draft?.planTableId).toBe('tblPlans')
    expect(draft?.planMapping).toEqual({ customer: '客户名称' })
  })

  it('persists drafts per user and never writes App Secret', () => {
    writeFeishuSettingsDraft(ownerId, sanitizeFeishuSettingsDraft({
      appId: 'cli_draft',
      appSecret: 'must-not-store',
      updatedAt: '2026-09-03T12:00:00.000Z',
    }))

    expect(window.localStorage.getItem(feishuSettingsDraftStorageKey(ownerId))).toContain('cli_draft')
    expect(window.localStorage.getItem(feishuSettingsDraftStorageKey(ownerId))).not.toMatch(/must-not-store|appSecret/i)
    expect(readFeishuSettingsDraft(ownerId)?.appId).toBe('cli_draft')
    expect(readFeishuSettingsDraft('USER-OTHER')).toBeNull()
  })

  it('treats default column titles as display labels, not as a reason to persist a mapping draft', () => {
    const status = fallbackUnconfiguredStatus()
    expect(buildFeishuSettingsDraft({
      status,
      appId: '',
      bitableAppToken: '',
      planTableId: '',
      orderTableId: '',
      planMapping: { ...status.mapping.plans },
      orderMapping: { ...status.mapping.orders },
    })).toBeNull()
    expect(PLAN_MAPPING_FIELDS.map((field) => field.title).join('、')).toContain('客户')
  })

  it('keeps manual warehouse and unit maps in a per-user draft', () => {
    const status = fallbackUnconfiguredStatus()
    const draft = buildFeishuSettingsDraft({
      status,
      appId: '',
      bitableAppToken: '',
      planTableId: '',
      orderTableId: '',
      planMapping: { customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位' },
      planCustomerMapping: { 客户A: 'customer-a' },
      planProductMapping: { 产品A: 'product-a' },
      planWarehouseMapping: { 上海: 'warehouse-shanghai' },
      planUnitMapping: { 箱: 'box' },
      orderMapping: {},
      orderWarehouseMapping: { 上海: 'warehouse-shanghai' },
      orderUnitMapping: { 吨: 'ton' },
    })

    expect(draft?.planWarehouseMapping).toEqual({ 上海: 'warehouse-shanghai' })
    expect(draft?.planUnitMapping).toEqual({ 箱: 'box' })
    expect(draft?.orderWarehouseMapping).toEqual({ 上海: 'warehouse-shanghai' })
    expect(draft?.orderUnitMapping).toEqual({ 吨: 'ton' })
  })
})
