import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import {
  mappingsEqual,
  ORDER_MAPPING_FIELDS,
  PLAN_MAPPING_FIELDS,
  PLAN_WEIGHT_FIELDS,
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
  orderMapping?: Record<string, string>
  orderProductMapping?: Record<string, string>
  orderCustomerMapping?: Record<string, string>
  orderWarehouseMapping?: Record<string, string>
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

function optionalMapping(value: unknown, fields?: readonly { key: string }[]): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const mapping = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !isForbiddenDraftKey(key) && (!fields || fields.some((field) => field.key === key)))
      .map(([key, entry]) => [key, String(entry ?? '').trim()]),
  )
  return Object.keys(mapping).length > 0 ? mapping : undefined
}

function boxColumnMapping(value: unknown, fields: readonly { key: string }[]) {
  const mapping = optionalMapping(value, fields)
  if (mapping && value && typeof value === 'object'
    && ['unit', 'unitMapping', 'totalQtyTon', 'totalBoxQty', 'qtyTon', 'boxQty'].some((key) => key in value)) {
    // A previously selected numeric column may contain tonnes or kilograms.
    // Require an explicit box-column selection instead of reinterpreting it.
    delete mapping.quantity
  }
  return mapping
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
  const planMapping = boxColumnMapping(row.planMapping, [...PLAN_MAPPING_FIELDS, ...PLAN_WEIGHT_FIELDS])
  if (planMapping) {
    if (Object.hasOwn(row, 'planUnitMapping')) delete planMapping.quantity
    draft.planMapping = planMapping
  }
  const planProductMapping = optionalMapping(row.planProductMapping)
  if (planProductMapping) draft.planProductMapping = planProductMapping
  const planCustomerMapping = optionalMapping(row.planCustomerMapping)
  if (planCustomerMapping) draft.planCustomerMapping = planCustomerMapping
  const planWarehouseMapping = optionalMapping(row.planWarehouseMapping)
  if (planWarehouseMapping) draft.planWarehouseMapping = planWarehouseMapping
  const orderMapping = boxColumnMapping(row.orderMapping, ORDER_MAPPING_FIELDS)
  if (orderMapping) {
    if (Object.hasOwn(row, 'orderUnitMapping')) delete orderMapping.quantity
    draft.orderMapping = orderMapping
  }
  const orderProductMapping = optionalMapping(row.orderProductMapping)
  if (orderProductMapping) draft.orderProductMapping = orderProductMapping
  const orderCustomerMapping = optionalMapping(row.orderCustomerMapping)
  if (orderCustomerMapping) draft.orderCustomerMapping = orderCustomerMapping
  const orderWarehouseMapping = optionalMapping(row.orderWarehouseMapping)
  if (orderWarehouseMapping) draft.orderWarehouseMapping = orderWarehouseMapping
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
    || draft.orderMapping
    || draft.orderProductMapping
    || draft.orderCustomerMapping
    || draft.orderWarehouseMapping
  )
}

export function feishuSettingsDraftSections(draft: FeishuBitableSettingsDraft | null | undefined): FeishuSettingsDraftSections {
  return {
    credentials: Boolean(draft?.appId),
    tables: Boolean(draft?.bitableAppToken || draft?.planTableId || draft?.orderTableId),
    planMapping: Boolean(draft?.planMapping || draft?.planProductMapping || draft?.planCustomerMapping || draft?.planWarehouseMapping),
    orderMapping: Boolean(draft?.orderMapping || draft?.orderProductMapping || draft?.orderCustomerMapping || draft?.orderWarehouseMapping),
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
      break
    case 'order-mapping':
      delete next.orderMapping
      delete next.orderProductMapping
      delete next.orderCustomerMapping
      delete next.orderWarehouseMapping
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
  orderMapping: Record<string, string>
  orderProductMapping?: Record<string, string>
  orderCustomerMapping?: Record<string, string>
  orderWarehouseMapping?: Record<string, string>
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
  if (!mappingsEqual(input.planMapping, input.status.mapping.plans, [...PLAN_MAPPING_FIELDS, ...PLAN_WEIGHT_FIELDS])) {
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
  return sanitizeFeishuSettingsDraft(draft)
}

export function readFeishuSettingsDraft(userId: string): FeishuBitableSettingsDraft | null {
  if (isReadOnlyPreviewActive()) return null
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
  if (isReadOnlyPreviewActive()) return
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

// Call only with the response to a successful, complete source refresh, never a
// cached status response. A draft for another source/column must remain intact.
export function pruneRefreshedFeishuDraft(
  draft: FeishuBitableSettingsDraft | null,
  refreshed: FeishuBitablePublicStatus,
): FeishuBitableSettingsDraft | null {
  if (!draft || draft.bitableAppToken || (draft.appId && draft.appId !== refreshed.appId)) return draft
  if (!['connected', 'pending_verification'].includes(refreshed.lastProbeStatus ?? '')) return draft
  const next = { ...draft }
  for (const [table, prefix] of [['plans', 'plan'], ['orders', 'order']] as const) {
    const tableId = draft[`${prefix}TableId`] ?? refreshed.tables[table].tableId
    if (!tableId || tableId !== refreshed.tables[table].tableId) continue
    const discovered = refreshed.discoveredTables.find(item => item.tableId === tableId)
    for (const [field, suffix] of [['product', 'ProductMapping'], ['customer', 'CustomerMapping'], ['warehouse', 'WarehouseMapping']] as const) {
      const selected = draft[`${prefix}Mapping`]?.[field] ?? refreshed.mapping[table][field]
      if (!selected || selected !== refreshed.mapping[table][field]) continue
      const sourceField = discovered?.fields?.find(item => item.fieldName === selected)
      if (!Array.isArray(sourceField?.options)) continue
      const key = `${prefix}${suffix}` as const
      const values = next[key]
      if (!values) continue
      const active = new Set(sourceField.options)
      const saved = refreshed.mapping[table][`${field}Mapping`] ?? {}
      next[key] = Object.fromEntries(Object.entries({ ...saved, ...values }).filter(([source]) => active.has(source)))
    }
  }
  return next
}
