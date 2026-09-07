// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fallbackUnconfiguredStatus, PLAN_MAPPING_FIELDS } from './feishuBitable'
import {
  buildFeishuSettingsDraft,
  feishuSettingsDraftStorageKey,
  readFeishuSettingsDraft,
  pruneRefreshedFeishuDraft,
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

  it('removes obsolete values from all draft dictionaries only after a complete refresh of the same source', () => {
    const status = fallbackUnconfiguredStatus()
    status.lastProbeStatus = 'connected'
    for (const table of ['plans', 'orders'] as const) {
      status.tables[table].tableId = table
      Object.assign(status.mapping[table], { product: '产品', customer: '客户', warehouse: '仓库' })
      status.discoveredTables.push({ tableId: table, tableName: table, fieldNames: ['产品', '客户', '仓库'],
        fields: ['产品', '客户', '仓库'].map(name => ({ fieldId: name, fieldName: name, type: 'text', options: ['当前值'] })) })
    }
    const draft = { updatedAt: '2026-09-07T12:00:00Z',
      planProductMapping: { 旧值: 'sku', 当前值: 'new-choice' },
      planCustomerMapping: { 旧值: 'customer' }, planWarehouseMapping: { 旧值: 'warehouse' },
      orderProductMapping: { 旧值: 'sku' }, orderCustomerMapping: { 当前值: 'customer' }, orderWarehouseMapping: { 旧值: 'warehouse' } }
    expect(pruneRefreshedFeishuDraft(draft, status)).toEqual({ ...draft,
      planProductMapping: { 当前值: 'new-choice' }, planCustomerMapping: {}, planWarehouseMapping: {},
      orderProductMapping: {}, orderWarehouseMapping: {} })
    expect(draft.planProductMapping).toHaveProperty('旧值')
    expect(pruneRefreshedFeishuDraft(draft, { ...status, lastProbeStatus: 'failed' })).toEqual(draft)
    expect(pruneRefreshedFeishuDraft({ ...draft, bitableAppToken: 'another-source' }, status)).toEqual({ ...draft, bitableAppToken: 'another-source' })
    const anotherTable = pruneRefreshedFeishuDraft({ ...draft, planTableId: 'different' }, status)
    expect(anotherTable?.planProductMapping).toEqual(draft.planProductMapping)
    const anotherColumn = pruneRefreshedFeishuDraft({ ...draft, planMapping: { product: '另一列' } }, status)
    expect(anotherColumn?.planProductMapping).toEqual(draft.planProductMapping)
    const missingColumn = structuredClone(status)
    missingColumn.discoveredTables[0].fields = []
    expect(pruneRefreshedFeishuDraft(draft, missingColumn)?.planProductMapping).toEqual(draft.planProductMapping)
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

  it('drops removed source-unit and tonne columns from restored drafts', () => {
    writeFeishuSettingsDraft(ownerId, {
      planMapping: { customer: '客户', quantity: '箱数', unit: '单位', totalQtyTon: '吨数', totalBoxQty: '旧箱数' },
      orderMapping: { quantity: '箱数', qtyTon: '吨数', boxQty: '旧箱数' },
      updatedAt: '2026-09-04T00:00:00Z',
    })
    const restored = readFeishuSettingsDraft(ownerId)
    expect(restored?.planMapping).toEqual({ customer: '客户' })
    expect(restored?.orderMapping).toBeUndefined()
  })

  it('invalidates quantity from old separate unit drafts without disturbing value maps', () => {
    const draft = sanitizeFeishuSettingsDraft({
      planMapping: { quantity: '数量' }, planUnitMapping: { 吨: 'ton' },
      orderMapping: { quantity: '数量' }, orderUnitMapping: { 千克: 'kilogram' },
      planProductMapping: { 产品A: 'product-a' },
    })
    expect(draft?.planMapping).not.toHaveProperty('quantity')
    expect(draft?.orderMapping).not.toHaveProperty('quantity')
    expect(draft?.planProductMapping).toEqual({ 产品A: 'product-a' })
    expect(draft).not.toHaveProperty('planUnitMapping')
  })

  it('keeps manual warehouse maps in a per-user draft', () => {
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
      orderMapping: {},
      orderWarehouseMapping: { 上海: 'warehouse-shanghai' },
    })

    expect(draft?.planWarehouseMapping).toEqual({ 上海: 'warehouse-shanghai' })
    expect(draft?.orderWarehouseMapping).toEqual({ 上海: 'warehouse-shanghai' })
  })
})
