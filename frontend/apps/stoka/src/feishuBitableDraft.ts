import {
  mappingsEqual,
  ORDER_MAPPING_FIELDS,
  PLAN_MAPPING_FIELDS,
  type FeishuBitablePublicStatus,
} from './feishuBitable'
import { type FeishuSettingsPanel } from './settingsQuery'

export const FEISHU_SETTINGS_DRAFT_SAVE_DELAY_MS = 300

const FORBIDDEN_DRAFT_KEYS = ['appsecret', 'app_secret', 'secret', 'verificationtoken'] as const

export type FeishuBitableSettingsDraft = {
  appId?: string
  bitableAppToken?: string
  planTableId?: string
  orderTableId?: string
  planMapping?: Record<string, string>
  planProductMapping?: Record<string, string>
  planCustomerMapping?: Record<string, string>
  planWarehouseMapping?: Record<string, string>
  planUnitMapping?: Record<string, string>
  orderMapping?: Record<string, string>
  orderProductMapping?: Record<string, string>
  orderCustomerMapping?: Record<string, string>
  orderWarehouseMapping?: Record<string, string>
  orderUnitMapping?: Record<string, string>
  updatedAt: string
}

export type FeishuSettingsDraftSections = {
  credentials: boolean
  tables: boolean
  planMapping: boolean
  orderMapping: boolean
}

export function feishuSettingsDraftStorageKey(userId: string) {
  return `stoka:feishu-bitable-draft:${userId}`
}

function isForbiddenDraftKey(key: string) {
  return FORBIDDEN_DRAFT_KEYS.includes(key.toLowerCase().replaceAll('-', '_') as typeof FORBIDDEN_DRAFT_KEYS[number])
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function optionalMapping(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const mapping = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !isForbiddenDraftKey(key))
      .map(([key, entry]) => [key, String(entry ?? '').trim()]),
  )
  return Object.keys(mapping).length > 0 ? mapping : undefined
}

export function sanitizeFeishuSettingsDraft(value: unknown): FeishuBitableSettingsDraft | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const draft: FeishuBitableSettingsDraft = {
    updatedAt: typeof row.updatedAt === 'string' && row.updatedAt.trim() ? row.updatedAt : new Date().toISOString(),
  }
  const appId = optionalText(row.appId)
  if (appId) draft.appId = appId
  const bitableAppToken = optionalText(row.bitableAppToken)
  if (bitableAppToken) draft.bitableAppToken = bitableAppToken
  const planTableId = optionalText(row.planTableId)
  if (planTableId) draft.planTableId = planTableId
  const orderTableId = optionalText(row.orderTableId)
  if (orderTableId) draft.orderTableId = orderTableId
  const planMapping = optionalMapping(row.planMapping)
  if (planMapping) draft.planMapping = planMapping
  const planProductMapping = optionalMapping(row.planProductMapping)
  if (planProductMapping) draft.planProductMapping = planProductMapping
  const planCustomerMapping = optionalMapping(row.planCustomerMapping)
  if (planCustomerMapping) draft.planCustomerMapping = planCustomerMapping
  const planWarehouseMapping = optionalMapping(row.planWarehouseMapping)
  if (planWarehouseMapping) draft.planWarehouseMapping = planWarehouseMapping
  const planUnitMapping = optionalMapping(row.planUnitMapping)
  if (planUnitMapping) draft.planUnitMapping = planUnitMapping
  const orderMapping = optionalMapping(row.orderMapping)
  if (orderMapping) draft.orderMapping = orderMapping
  const orderProductMapping = optionalMapping(row.orderProductMapping)
  if (orderProductMapping) draft.orderProductMapping = orderProductMapping
  const orderCustomerMapping = optionalMapping(row.orderCustomerMapping)
  if (orderCustomerMapping) draft.orderCustomerMapping = orderCustomerMapping
  const orderWarehouseMapping = optionalMapping(row.orderWarehouseMapping)
  if (orderWarehouseMapping) draft.orderWarehouseMapping = orderWarehouseMapping
  const orderUnitMapping = optionalMapping(row.orderUnitMapping)
  if (orderUnitMapping) draft.orderUnitMapping = orderUnitMapping
  return feishuSettingsDraftHasContent(draft) ? draft : null
}

export function feishuSettingsDraftHasContent(draft: FeishuBitableSettingsDraft | null | undefined) {
  if (!draft) return false
  return Boolean(
    draft.appId
    || draft.bitableAppToken
    || draft.planTableId
    || draft.orderTableId
    || draft.planMapping
    || draft.planProductMapping
    || draft.planCustomerMapping
    || draft.planWarehouseMapping
    || draft.planUnitMapping
    || draft.orderMapping
    || draft.orderProductMapping
    || draft.orderCustomerMapping
    || draft.orderWarehouseMapping
    || draft.orderUnitMapping
  )
}

export function feishuSettingsDraftSections(draft: FeishuBitableSettingsDraft | null | undefined): FeishuSettingsDraftSections {
  return {
    credentials: Boolean(draft?.appId),
    tables: Boolean(draft?.bitableAppToken || draft?.planTableId || draft?.orderTableId),
    planMapping: Boolean(draft?.planMapping || draft?.planProductMapping || draft?.planCustomerMapping || draft?.planWarehouseMapping || draft?.planUnitMapping),
    orderMapping: Boolean(draft?.orderMapping || draft?.orderProductMapping || draft?.orderCustomerMapping || draft?.orderWarehouseMapping || draft?.orderUnitMapping),
  }
}

export function panelHasFeishuDraft(panel: FeishuSettingsPanel, sections: FeishuSettingsDraftSections) {
  switch (panel) {
    case 'credentials':
      return sections.credentials
    case 'tables':
      return sections.tables
    case 'plan-mapping':
      return sections.planMapping
    case 'order-mapping':
      return sections.orderMapping
    default: {
      const exhaustive: never = panel
      return exhaustive
    }
  }
}

export function omitFeishuDraftSection(
  draft: FeishuBitableSettingsDraft | null,
  panel: FeishuSettingsPanel,
): FeishuBitableSettingsDraft | null {
  if (!draft) return null
  const next = { ...draft }
  switch (panel) {
    case 'credentials':
      delete next.appId
      break
    case 'tables':
      delete next.bitableAppToken
      delete next.planTableId
      delete next.orderTableId
      break
    case 'plan-mapping':
      delete next.planMapping
      delete next.planProductMapping
      delete next.planCustomerMapping
      delete next.planWarehouseMapping
      delete next.planUnitMapping
      break
    case 'order-mapping':
      delete next.orderMapping
      delete next.orderProductMapping
      delete next.orderCustomerMapping
      delete next.orderWarehouseMapping
      delete next.orderUnitMapping
      break
    default: {
      const exhaustive: never = panel
      return exhaustive
    }
  }
  return sanitizeFeishuSettingsDraft(next)
}

export function buildFeishuSettingsDraft(input: {
  status: FeishuBitablePublicStatus
  appId: string
  bitableAppToken: string
  planTableId: string
  orderTableId: string
  planMapping: Record<string, string>
  planProductMapping?: Record<string, string>
  planCustomerMapping?: Record<string, string>
  planWarehouseMapping?: Record<string, string>
  planUnitMapping?: Record<string, string>
  orderMapping: Record<string, string>
  orderProductMapping?: Record<string, string>
  orderCustomerMapping?: Record<string, string>
  orderWarehouseMapping?: Record<string, string>
  orderUnitMapping?: Record<string, string>
}): FeishuBitableSettingsDraft | null {
  const draft: FeishuBitableSettingsDraft = { updatedAt: new Date().toISOString() }
  if (input.appId.trim() !== (input.status.appId ?? '').trim()) {
    draft.appId = input.appId.trim()
  }
  if (input.bitableAppToken.trim()) {
    draft.bitableAppToken = input.bitableAppToken.trim()
  }
  if (input.planTableId.trim() !== (input.status.tables.plans.tableId ?? '').trim()) {
    draft.planTableId = input.planTableId.trim()
  }
  if (input.orderTableId.trim() !== (input.status.tables.orders.tableId ?? '').trim()) {
    draft.orderTableId = input.orderTableId.trim()
  }
  if (!mappingsEqual(input.planMapping, input.status.mapping.plans, PLAN_MAPPING_FIELDS)) {
    draft.planMapping = { ...input.planMapping }
  }
  if (input.planProductMapping && JSON.stringify(input.planProductMapping) !== JSON.stringify(input.status.mapping.plans.productMapping ?? {})) {
    draft.planProductMapping = { ...input.planProductMapping }
  }
  if (input.planCustomerMapping && JSON.stringify(input.planCustomerMapping) !== JSON.stringify(input.status.mapping.plans.customerMapping ?? {})) {
    draft.planCustomerMapping = { ...input.planCustomerMapping }
  }
  if (input.planWarehouseMapping && JSON.stringify(input.planWarehouseMapping) !== JSON.stringify(input.status.mapping.plans.warehouseMapping ?? {})) {
    draft.planWarehouseMapping = { ...input.planWarehouseMapping }
  }
  if (input.planUnitMapping && JSON.stringify(input.planUnitMapping) !== JSON.stringify(input.status.mapping.plans.unitMapping ?? {})) {
    draft.planUnitMapping = { ...input.planUnitMapping }
  }
  if (!mappingsEqual(input.orderMapping, input.status.mapping.orders, ORDER_MAPPING_FIELDS)) {
    draft.orderMapping = { ...input.orderMapping }
  }
  if (input.orderProductMapping && JSON.stringify(input.orderProductMapping) !== JSON.stringify(input.status.mapping.orders.productMapping ?? {})) {
    draft.orderProductMapping = { ...input.orderProductMapping }
  }
  if (input.orderCustomerMapping && JSON.stringify(input.orderCustomerMapping) !== JSON.stringify(input.status.mapping.orders.customerMapping ?? {})) {
    draft.orderCustomerMapping = { ...input.orderCustomerMapping }
  }
  if (input.orderWarehouseMapping && JSON.stringify(input.orderWarehouseMapping) !== JSON.stringify(input.status.mapping.orders.warehouseMapping ?? {})) {
    draft.orderWarehouseMapping = { ...input.orderWarehouseMapping }
  }
  if (input.orderUnitMapping && JSON.stringify(input.orderUnitMapping) !== JSON.stringify(input.status.mapping.orders.unitMapping ?? {})) {
    draft.orderUnitMapping = { ...input.orderUnitMapping }
  }
  return sanitizeFeishuSettingsDraft(draft)
}

export function readFeishuSettingsDraft(userId: string): FeishuBitableSettingsDraft | null {
  if (!userId.trim()) return null
  try {
    const raw = window.localStorage.getItem(feishuSettingsDraftStorageKey(userId))
    if (!raw) return null
    return sanitizeFeishuSettingsDraft(JSON.parse(raw) as unknown)
  } catch {
    return null
  }
}

export function writeFeishuSettingsDraft(userId: string, draft: FeishuBitableSettingsDraft | null) {
  if (!userId.trim()) return
  const key = feishuSettingsDraftStorageKey(userId)
  const sanitized = sanitizeFeishuSettingsDraft(draft)
  try {
    if (!sanitized) {
      window.localStorage.removeItem(key)
      return
    }
    window.localStorage.setItem(key, JSON.stringify(sanitized))
  } catch {
    // Ignore quota or privacy-mode failures; the in-memory form still keeps the current session.
  }
}
