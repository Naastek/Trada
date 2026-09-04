import { assertStrongProductionSecret, isProductionLikeEnvironment } from '@trada/shared/moduleAccess'
import { assertProductionFeishuAppId, env } from '../../env.js'
import { badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import type { FeishuBitableClient } from './feishuBitableClient.js'
import { createLiveFeishuBitableClient } from './feishuBitableClient.js'
import {
  type BitableFieldMapping,
  type BitableMode,
  type FeishuBitablePublicStatus,
  type FeishuBitableSyncSummary,
  type TableCapability,
  FEISHU_BITABLE_SETTING_ID,
  capabilityStatusForTable,
  maskSecret,
  overallCapabilityStatus,
  parseFeishuBitableLocator,
  parseFieldMapping,
  storedBitableToken,
  unmappedRequiredOrderFieldLabels,
  unmappedRequiredPlanFieldLabels,
  usesManualQuantityUnit,
} from './feishuBitableContract.js'
import { normalizeProductPackageUnit } from '../shared/productPackaging.js'
import { createMockFeishuBitableClient } from './feishuBitableMockFixture.js'

export type FeishuBitableRuntime = {
  mode: BitableMode
  appId?: string
  appSecret?: string
  openApiBaseUrl: string
  client?: FeishuBitableClient
}

type SettingsRow = {
  id: string
  app_id: string | null
  app_secret: string | null
  bitable_app_token: string | null
  plan_table_id: string | null
  order_table_id: string | null
  field_mapping_json: unknown
  last_probe_at: Date | string | null
  last_probe_status: string | null
  last_probe_error: string | null
  last_probe_tables_json: unknown
  last_sync_at: Date | string | null
  last_sync_status: string | null
  last_sync_error: string | null
  last_sync_summary_json: unknown
}

type DiscoveredTable = {
  tableId: string
  tableName: string
  fieldNames: string[]
}

export function runtimeFromEnv(overrides: Partial<FeishuBitableRuntime> = {}): FeishuBitableRuntime {
  return {
    mode: overrides.mode ?? env.STOKA_FEISHU_BITABLE_MODE,
    appId: overrides.appId ?? env.STOKA_FEISHU_APP_ID,
    appSecret: overrides.appSecret ?? env.STOKA_FEISHU_APP_SECRET,
    openApiBaseUrl: overrides.openApiBaseUrl ?? env.STOKA_FEISHU_OPEN_API_BASE_URL,
    ...(overrides.client ? { client: overrides.client } : {}),
  }
}

export function runtimeWithStoredCredentials(
  runtime: FeishuBitableRuntime,
  row: SettingsRow | null | undefined,
): FeishuBitableRuntime {
  return {
    ...runtime,
    appId: row?.app_id?.trim() || runtime.appId,
    appSecret: row?.app_secret?.trim() || runtime.appSecret,
  }
}

export function credentialsConfigured(runtime: FeishuBitableRuntime): boolean {
  if (runtime.mode === 'mock') return true
  return Boolean(runtime.appId?.trim() && runtime.appSecret?.trim())
}

export function resolveFeishuBitableClient(runtime: FeishuBitableRuntime): FeishuBitableClient {
  if (runtime.client) return runtime.client
  if (runtime.mode === 'mock') return createMockFeishuBitableClient()
  if (!runtime.appId || !runtime.appSecret) {
    throw new Error('未配置 Stoka 飞书 App ID / App Secret')
  }
  return createLiveFeishuBitableClient({
    appId: runtime.appId,
    appSecret: runtime.appSecret,
    openApiBaseUrl: runtime.openApiBaseUrl || 'https://open.feishu.cn',
  })
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.valueOf()) ? String(value) : parsed.toISOString()
}

function discoveredTables(value: unknown): DiscoveredTable[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const row = item as Record<string, unknown>
    const tableId = String(row.tableId ?? '').trim()
    const tableName = String(row.tableName ?? tableId).trim()
    const fieldNames = Array.isArray(row.fieldNames)
      ? row.fieldNames.map((name) => String(name ?? '').trim()).filter(Boolean)
      : []
    const rawFields = Array.isArray(row.fields) ? row.fields : []
    const fields = rawFields.map((f) => {
      const obj = f && typeof f === 'object' ? (f as Record<string, unknown>) : {}
      const rawOpts = Array.isArray(obj.options) ? obj.options : []
      return {
        fieldId: String(obj.fieldId ?? ''),
        fieldName: String(obj.fieldName ?? ''),
        type: String(obj.type ?? ''),
        options: rawOpts.map((o) => String(o ?? '').trim()).filter(Boolean),
      }
    })
    return tableId ? [{ tableId, tableName, fieldNames, fields: fields.length > 0 ? fields : undefined }] : []
  })
}

function syncSummary(value: unknown): FeishuBitableSyncSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  return {
    plansRead: Number(row.plansRead ?? 0),
    plansUpserted: Number(row.plansUpserted ?? 0),
    plansRemoved: Number(row.plansRemoved ?? 0),
    ordersRead: Number(row.ordersRead ?? 0),
    ordersUpserted: Number(row.ordersUpserted ?? 0),
    ordersRemoved: Number(row.ordersRemoved ?? 0),
    mappingIssues: Array.isArray(row.mappingIssues) ? row.mappingIssues as FeishuBitableSyncSummary['mappingIssues'] : [],
  }
}

function optionalText(value: unknown): string | null {
  const trimmed = String(value ?? '').trim()
  return trimmed || null
}

export function assertProductionCredentials(
  appId: string | null,
  appSecret: string | null,
  nodeEnv: string = env.NODE_ENV,
) {
  if (!isProductionLikeEnvironment(nodeEnv)) return
  if (!appId && !appSecret) return
  try {
    if (appId) {
      assertProductionFeishuAppId('STOKA_FEISHU_APP_ID', appId)
    }
    if (appSecret) {
      assertStrongProductionSecret('STOKA_FEISHU_APP_SECRET', appSecret)
    }
  } catch (error) {
    badRequest(error instanceof Error ? error.message : '飞书凭据不符合生产要求')
  }
}

export async function loadSettingsRow(pool: Queryable): Promise<SettingsRow | null> {
  const result = await pool.query<SettingsRow>(
    'select * from feishu_bitable_settings where id = $1',
    [FEISHU_BITABLE_SETTING_ID],
  )
  return result.rows[0] ?? null
}

export async function ensureSettingsRow(pool: Queryable): Promise<SettingsRow> {
  const existing = await loadSettingsRow(pool)
  if (existing) return existing
  await pool.query(
    `insert into feishu_bitable_settings (id, field_mapping_json)
     values ($1, $2::jsonb)
     on conflict (id) do nothing`,
    [FEISHU_BITABLE_SETTING_ID, JSON.stringify(parseFieldMapping(null))],
  )
  const created = await loadSettingsRow(pool)
  if (!created) throw new Error('无法初始化飞书多维表格配置')
  return created
}

function tableCapability(input: {
  runtime: FeishuBitableRuntime
  tableId: string | null
  mapping: BitableFieldMapping
  kind: 'plans' | 'orders'
  discovered: DiscoveredTable[]
  lastReadAt: string | null
  lastReadRecordCount: number | null
  lastError: string | null
}): TableCapability {
  const discovered = input.discovered.find((table) => table.tableId === input.tableId) ?? null
  const missingFieldLabels = input.kind === 'plans'
    ? unmappedRequiredPlanFieldLabels(input.mapping.plans, discovered?.fieldNames ?? null)
    : unmappedRequiredOrderFieldLabels(input.mapping.orders, discovered?.fieldNames ?? null)
  const mappingComplete = Boolean(input.tableId) && missingFieldLabels.length === 0
  return {
    configured: Boolean(input.tableId),
    tableId: input.tableId,
    tableName: discovered?.tableName ?? null,
    fieldMappingComplete: mappingComplete,
    missingFieldLabels,
    lastReadAt: input.lastReadAt,
    lastReadRecordCount: input.lastReadRecordCount,
    lastError: input.lastError,
    capabilityStatus: capabilityStatusForTable({
      mode: input.runtime.mode,
      credentialsConfigured: credentialsConfigured(input.runtime),
      tableConfigured: Boolean(input.tableId),
      mappingComplete,
      lastReadAt: input.lastReadAt,
      lastError: input.lastError,
    }),
  }
}

export function publicStatus(runtime: FeishuBitableRuntime, row: SettingsRow | null): FeishuBitablePublicStatus {
  const resolved = runtimeWithStoredCredentials(runtime, row)
  const mapping = parseFieldMapping(row?.field_mapping_json)
  const discovered = discoveredTables(row?.last_probe_tables_json)
  const lastSync = syncSummary(row?.last_sync_summary_json)
  const lastProbeError = row?.last_probe_error ?? null
  const lastSyncError = row?.last_sync_error ?? null
  const plans = tableCapability({
    runtime: resolved,
    tableId: row?.plan_table_id?.trim() || null,
    mapping,
    kind: 'plans',
    discovered,
    lastReadAt: iso(row?.last_probe_at),
    lastReadRecordCount: lastSync?.plansRead ?? null,
    lastError: lastProbeError,
  })
  const orders = tableCapability({
    runtime: resolved,
    tableId: row?.order_table_id?.trim() || null,
    mapping,
    kind: 'orders',
    discovered,
    lastReadAt: iso(row?.last_probe_at),
    lastReadRecordCount: lastSync?.ordersRead ?? null,
    lastError: lastProbeError,
  })
  const notes: string[] = []
  if (!credentialsConfigured(resolved)) {
    notes.push('未配置 Stoka 自己的飞书 App ID / App Secret。请在系统设置「连接飞书多维表格」填写，不要复用 Seal 或 Expenses 凭据。')
  }
  if (resolved.mode === 'mock') {
    notes.push('当前为本地 Mock，不是真实飞书接入。界面不得显示为已接入。')
  }
  if (!row?.bitable_app_token?.trim()) {
    notes.push('尚未粘贴飞书表格链接。打开表格后复制浏览器地址栏整段即可，知识库 /wiki/ 链接也可以。')
  }
  return {
    capabilityStatus: overallCapabilityStatus({ plans, orders }),
    mode: resolved.mode,
    credentialsConfigured: credentialsConfigured(resolved),
    appId: resolved.appId?.trim() || null,
    appIdMasked: maskSecret(resolved.appId),
    appSecretConfigured: Boolean(resolved.appSecret?.trim()),
    bitableAppTokenConfigured: Boolean(row?.bitable_app_token?.trim()),
    bitableAppTokenMasked: maskSecret(row?.bitable_app_token),
    mapping,
    tables: { plans, orders },
    discoveredTables: discovered,
    lastProbeAt: iso(row?.last_probe_at),
    lastProbeStatus: row?.last_probe_status ?? null,
    lastProbeError,
    lastSyncAt: iso(row?.last_sync_at),
    lastSyncStatus: row?.last_sync_status ?? null,
    lastSyncError,
    lastSyncSummary: lastSync,
    notes,
  }
}

export async function getPublicStatus(pool: Queryable, runtime: FeishuBitableRuntime): Promise<FeishuBitablePublicStatus> {
  return publicStatus(runtime, await loadSettingsRow(pool))
}

export async function saveBitableSettings(
  pool: Queryable,
  userId: string | undefined,
  input: {
    appId?: unknown
    appSecret?: unknown
    bitableAppToken?: unknown
    planTableId?: unknown
    orderTableId?: unknown
    mapping?: unknown
  },
): Promise<SettingsRow> {
  await ensureSettingsRow(pool)
  const current = await loadSettingsRow(pool)
  const appId = input.appId === undefined
    ? current?.app_id ?? null
    : optionalText(input.appId)
  const appSecret = input.appSecret === undefined || String(input.appSecret ?? '').trim() === ''
    ? current?.app_secret ?? null
    : String(input.appSecret).trim()
  const bitableLocator = parseFeishuBitableLocator(
    input.bitableAppToken === undefined ? current?.bitable_app_token ?? null : input.bitableAppToken,
  )
  const planLocator = parseFeishuBitableLocator(
    input.planTableId === undefined ? current?.plan_table_id ?? null : input.planTableId,
  )
  const orderLocator = parseFeishuBitableLocator(
    input.orderTableId === undefined ? current?.order_table_id ?? null : input.orderTableId,
  )
  const bitableAppToken = input.bitableAppToken === undefined
    ? current?.bitable_app_token ?? null
    : storedBitableToken(bitableLocator) ?? optionalText(input.bitableAppToken)
  const planTableId = input.planTableId === undefined
    ? current?.plan_table_id ?? null
    : planLocator.tableId ?? optionalText(input.planTableId)
  const orderTableId = input.orderTableId === undefined
    ? current?.order_table_id ?? null
    : orderLocator.tableId ?? optionalText(input.orderTableId)
  const resolvedPlanTableId = planTableId || (input.bitableAppToken === undefined ? null : bitableLocator.tableId)
  const resolvedOrderTableId = orderTableId
  const mapping = input.mapping === undefined
    ? parseFieldMapping(current?.field_mapping_json)
    : parseFieldMapping(input.mapping)
  const assertManualQuantityMode = (tableLabel: string, fieldMapping: typeof mapping.plans | typeof mapping.orders, legacyQuantityFields: string[]) => {
    if (!usesManualQuantityUnit(fieldMapping)) return
    if (!fieldMapping.quantity?.trim() || !fieldMapping.unit?.trim()) {
      badRequest(`${tableLabel}的数量和单位必须同时选择`)
    }
    if (legacyQuantityFields.some((field) => field?.trim())) {
      badRequest(`${tableLabel}不能同时配置手动数量单位与旧的吨数或箱数字段`)
    }
  }
  const assertUnitMappings = (tableLabel: string, fieldMapping: typeof mapping.plans | typeof mapping.orders) => {
    for (const [sourceUnit, targetUnit] of Object.entries(fieldMapping.unitMapping ?? {})) {
      if (targetUnit === 'box' || targetUnit === 'kilogram' || targetUnit === 'ton') continue
      if (targetUnit.startsWith('package:')) {
        normalizeProductPackageUnit(targetUnit.slice('package:'.length))
        continue
      }
      badRequest(`${tableLabel}的单位“${sourceUnit}”映射无效；请选择箱、千克、吨或产品包装单位`)
    }
  }
  assertManualQuantityMode('计划', mapping.plans, [mapping.plans.totalQtyTon, mapping.plans.totalBoxQty])
  assertManualQuantityMode('订单', mapping.orders, [mapping.orders.qtyTon, mapping.orders.boxQty])
  assertUnitMappings('计划', mapping.plans)
  assertUnitMappings('订单', mapping.orders)
  assertProductionCredentials(appId, appSecret)
  const updated = await pool.query<SettingsRow>(
    `update feishu_bitable_settings
     set app_id = $2,
         app_secret = $3,
         bitable_app_token = $4,
         plan_table_id = $5,
         order_table_id = $6,
         field_mapping_json = $7::jsonb,
         updated_by = $8,
         updated_at = now()
     where id = $1
     returning *`,
    [FEISHU_BITABLE_SETTING_ID, appId, appSecret, bitableAppToken, resolvedPlanTableId, resolvedOrderTableId, JSON.stringify(mapping), userId ?? null],
  )
  const row = updated.rows[0]
  if (!row) badRequest('飞书多维表格配置不存在')
  await logOperation(pool, {
    userId,
    actionType: 'update',
    objectType: 'feishu_bitable_settings',
    objectId: FEISHU_BITABLE_SETTING_ID,
    oldValue: {
      appIdMasked: maskSecret(current?.app_id),
      appSecretConfigured: Boolean(current?.app_secret?.trim()),
      bitableAppTokenMasked: maskSecret(current?.bitable_app_token),
      planTableId: current?.plan_table_id ?? null,
      orderTableId: current?.order_table_id ?? null,
      mapping: parseFieldMapping(current?.field_mapping_json),
    },
    newValue: {
      appIdMasked: maskSecret(appId),
      appSecretConfigured: Boolean(appSecret?.trim()),
      bitableAppTokenMasked: maskSecret(bitableAppToken),
      planTableId: resolvedPlanTableId,
      orderTableId: resolvedOrderTableId,
      mapping,
    },
  })
  return row
}

export async function resolveStoredBitableAppToken(
  pool: Queryable,
  runtime: FeishuBitableRuntime,
  settings: SettingsRow,
): Promise<string> {
  const locator = parseFeishuBitableLocator(settings.bitable_app_token)
  const stored = storedBitableToken(locator)
  if (!stored) badRequest('请先粘贴飞书表格链接')
  if (locator.kind !== 'wiki') return stored
  if (runtime.mode === 'mock') return stored
  const client = resolveFeishuBitableClient(runtime)
  const appToken = await client.resolveWikiBitableAppToken(stored)
  if (appToken !== settings.bitable_app_token) {
    await pool.query(
      `update feishu_bitable_settings
       set bitable_app_token = $2, updated_at = now()
       where id = $1`,
      [FEISHU_BITABLE_SETTING_ID, appToken],
    )
  }
  return appToken
}

export async function recordProbeResult(
  pool: Queryable,
  input: {
    status: 'connected' | 'failed' | 'pending_verification'
    error?: string | null
    tables?: DiscoveredTable[]
  },
): Promise<void> {
  await ensureSettingsRow(pool)
  await pool.query(
    `update feishu_bitable_settings
     set last_probe_at = now(),
         last_probe_status = $2,
         last_probe_error = $3,
         last_probe_tables_json = $4::jsonb,
         updated_at = now()
     where id = $1`,
    [
      FEISHU_BITABLE_SETTING_ID,
      input.status,
      input.error ?? null,
      JSON.stringify(input.tables ?? []),
    ],
  )
}

export async function recordSyncResult(
  pool: Queryable,
  input: {
    status: 'success' | 'partial' | 'failed'
    error?: string | null
    summary?: FeishuBitableSyncSummary | null
    userId?: string | null
  },
): Promise<void> {
  await ensureSettingsRow(pool)
  await pool.query(
    `update feishu_bitable_settings
     set last_sync_at = now(),
         last_sync_status = $2,
         last_sync_error = $3,
         last_sync_summary_json = $4::jsonb,
         updated_at = now()
     where id = $1`,
    [FEISHU_BITABLE_SETTING_ID, input.status, input.error ?? null, JSON.stringify(input.summary ?? null)],
  )
  await pool.query(
    `insert into feishu_bitable_sync_runs
      (id, triggered_by, started_at, finished_at, status, summary_json, error_message)
     values ($1, $2, now(), now(), $3, $4::jsonb, $5)`,
    [
      createId('FEISHU-RUN'),
      input.userId ?? null,
      input.status,
      JSON.stringify(input.summary ?? null),
      input.error ?? null,
    ],
  )
}
