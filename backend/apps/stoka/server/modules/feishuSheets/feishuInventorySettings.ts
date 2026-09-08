import { createHash, randomUUID } from 'node:crypto'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  getInventoryImportTemplate,
  validateInventoryImportTemplateRules,
  type InventoryImportTemplate,
  type InventoryImportTemplateRules,
} from '../inventory/inventoryImportTemplateService.js'
import {
  loadSettingsRow,
  runtimeWithStoredCredentials,
  type FeishuBitableRuntime,
} from '../feishuBitable/feishuBitableSettings.js'
import {
  createLiveFeishuSheetsClient,
  parseFeishuSheetsLocator,
  type FeishuSheetsClient,
} from './feishuSheetsClient.js'

export const FEISHU_INVENTORY_SETTING_ID = 'default'

export type FeishuInventoryRuntime = {
  nodeEnv: string
  credentialsRuntime: FeishuBitableRuntime
  readWorkbook?: FeishuSheetsClient['readWorkbook']
}

export type FeishuInventorySettingsRow = {
  id: string
  source_url: string
  template_id: string | null
  source_rules: FeishuInventorySourceRules | string | null
  revision: string
  document_title: string | null
  last_read_at: Date | string | null
  last_read_status: string | null
  last_read_error: string | null
  last_sync_at: Date | string | null
  last_sync_status: string | null
  last_sync_error: string | null
  last_snapshot_id: string | null
  updated_by: string | null
  updated_at: Date | string
}

export type FeishuInventorySourceRules = Pick<
  InventoryImportTemplateRules,
  'totalRowPolicy' | 'sheetProductMappings' | 'ignoredSheetNames' | 'warehouseMappings'
>

export type FeishuInventoryPublicSettings = {
  configured: boolean
  sourceUrl: string | null
  templateId: string | null
  template: InventoryImportTemplate | null
  rules: FeishuInventorySourceRules | null
  credentialsConfigured: boolean
  documentTitle: string | null
  revision: string | null
  lastReadAt: string | null
  lastReadStatus: 'success' | 'failed' | null
  lastReadError: string | null
  lastSyncAt: string | null
  lastSyncStatus: 'success' | 'failed' | null
  lastSyncError: string | null
  lastSnapshotId: string | null
}

type ReaderContext = {
  client: FeishuSheetsClient
  credentialsDigest: string
}

export type FeishuInventoryContext = ReaderContext & {
  settings: FeishuInventorySettingsRow
  template: InventoryImportTemplate
  sourceRules: FeishuInventorySourceRules
  legacyTemplateId: string | null
}

function jsonValue<T>(value: T | string): T {
  return (typeof value === 'string' ? JSON.parse(value) : value) as T
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right, 'en'))
        .map(([key, entry]) => [key, canonical(entry)]),
    )
  }
  return value
}

export function feishuInventorySourceRulesDigest(rules: FeishuInventorySourceRules): string {
  return createHash('sha256').update(JSON.stringify(canonical(rules))).digest('hex')
}

function sourceRulesFromTemplate(template: InventoryImportTemplate): FeishuInventorySourceRules {
  return {
    totalRowPolicy: template.totalRowPolicy,
    sheetProductMappings: template.sheetProductMappings,
    ignoredSheetNames: [...template.ignoredSheetNames],
    warehouseMappings: template.warehouseMappings,
  }
}

function sourceTemplate(settings: FeishuInventorySettingsRow, rules: FeishuInventorySourceRules): InventoryImportTemplate {
  return {
    id: `feishu-source:${settings.revision}`,
    name: '飞书库存与在途',
    isDefault: false,
    ...rules,
    warehouseColumn: 'B',
    quantityColumn: 'C',
    dataStartRow: 3,
    quantityUnit: 'ton',
    createdAt: settings.updated_at,
    updatedAt: settings.updated_at,
  }
}

async function normalizeSourceRules(pool: Queryable, input: unknown): Promise<FeishuInventorySourceRules> {
  const rules = await validateInventoryImportTemplateRules(pool, {
    ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}),
    warehouseColumn: 'B',
    quantityColumn: 'C',
    dataStartRow: 3,
    quantityUnit: 'ton',
  })
  return sourceRulesFromTemplate({
    id: '', name: '', isDefault: false, createdAt: '', updatedAt: '', ...rules,
  })
}

function hydrateStoredSourceRules(input: FeishuInventorySourceRules | string): FeishuInventorySourceRules {
  const value = jsonValue(input)
  if (!value || typeof value !== 'object' || Array.isArray(value)) badRequest('已保存的飞书来源匹配规则格式不正确，请重新保存')
  const body = value as Record<string, unknown>
  if (body.totalRowPolicy !== 'ignore' && body.totalRowPolicy !== 'include') {
    badRequest('已保存的合计行规则格式不正确，请重新保存')
  }
  if (!body.sheetProductMappings || typeof body.sheetProductMappings !== 'object' || Array.isArray(body.sheetProductMappings)) {
    badRequest('已保存的工作表产品映射格式不正确，请重新保存')
  }
  if (!Array.isArray(body.ignoredSheetNames)) badRequest('已保存的忽略工作表规则格式不正确，请重新保存')
  if (!body.warehouseMappings || typeof body.warehouseMappings !== 'object' || Array.isArray(body.warehouseMappings)) {
    badRequest('已保存的仓库映射格式不正确，请重新保存')
  }
  const sheetProductMappings = Object.fromEntries(
    Object.entries(body.sheetProductMappings as Record<string, unknown>)
      .filter(([sheetName, productId]) => Boolean(sheetName) && typeof productId === 'string')
      .map(([sheetName, productId]) => [sheetName, String(productId)]),
  )
  const ignoredSheetNames = body.ignoredSheetNames.filter((name): name is string => typeof name === 'string')
  const warehouseMappings = Object.fromEntries(
    Object.entries(body.warehouseMappings as Record<string, unknown>)
      .filter(([, warehouseId]) => warehouseId === null || typeof warehouseId === 'string')
      .filter(([source]) => Boolean(source))
      .map(([source, warehouseId]) => [source, warehouseId as string | null]),
  )
  return { totalRowPolicy: body.totalRowPolicy, sheetProductMappings, ignoredSheetNames, warehouseMappings }
}

async function resolveStoredRules(
  pool: Queryable,
  settings: FeishuInventorySettingsRow,
  validateActiveMappings = true,
): Promise<{ rules: FeishuInventorySourceRules, legacyTemplate: InventoryImportTemplate | null }> {
  if (settings.source_rules !== null && settings.source_rules !== undefined) {
    const storedRules = hydrateStoredSourceRules(settings.source_rules)
    return {
      rules: validateActiveMappings ? await normalizeSourceRules(pool, storedRules) : storedRules,
      legacyTemplate: null,
    }
  }
  if (!settings.template_id) badRequest('请先配置飞书库存与在途来源表和匹配规则')
  const legacyTemplate = await getInventoryImportTemplate(pool, settings.template_id)
  if (
    legacyTemplate.warehouseColumn !== 'B'
    || legacyTemplate.quantityColumn !== 'C'
    || legacyTemplate.dataStartRow !== 3
    || legacyTemplate.quantityUnit !== 'ton'
  ) {
    badRequest('原库存模板格式与飞书库存来源不兼容，请重新保存来源匹配规则')
  }
  const legacyRules = sourceRulesFromTemplate(legacyTemplate)
  return {
    rules: validateActiveMappings ? await normalizeSourceRules(pool, legacyRules) : legacyRules,
    legacyTemplate,
  }
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.valueOf()) ? String(value) : parsed.toISOString()
}

function publicStatus(value: unknown): 'success' | 'failed' | null {
  return value === 'success' || value === 'failed' ? value : null
}

function injectedReaderAllowed(runtime: FeishuInventoryRuntime): boolean {
  return runtime.nodeEnv === 'test' || runtime.nodeEnv === 'development'
}

function credentialDigest(appId: string | undefined, appSecret: string | undefined, injected: boolean): string {
  const value = {
    kind: injected ? 'injected-read-workbook' : 'live-feishu-sheets',
    appId: appId?.trim() ?? '',
    appSecret: appSecret?.trim() ?? '',
  }
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export async function loadFeishuInventorySettingsRow(pool: Queryable): Promise<FeishuInventorySettingsRow | null> {
  const result = await pool.query<FeishuInventorySettingsRow>(
    'select * from feishu_inventory_settings where id = $1',
    [FEISHU_INVENTORY_SETTING_ID],
  )
  return result.rows[0] ?? null
}

async function resolvedCredentials(pool: Queryable, runtime: FeishuInventoryRuntime) {
  const stored = await loadSettingsRow(pool)
  return runtimeWithStoredCredentials(runtime.credentialsRuntime, stored)
}

export async function loadFeishuInventoryReader(
  pool: Queryable,
  runtime: FeishuInventoryRuntime,
): Promise<ReaderContext> {
  const credentials = await resolvedCredentials(pool, runtime)
  if (runtime.readWorkbook) {
    if (!injectedReaderAllowed(runtime)) {
      throw new HttpError(500, '当前运行环境禁止使用模拟飞书电子表格读取器')
    }
    return {
      client: { readWorkbook: runtime.readWorkbook },
      credentialsDigest: credentialDigest(credentials.appId, credentials.appSecret, true),
    }
  }
  const appId = credentials.appId?.trim()
  const appSecret = credentials.appSecret?.trim()
  if (!appId || !appSecret) {
    badRequest('Stoka 飞书应用凭据未配置，请先在飞书接入设置中配置 App ID 和 App Secret')
  }
  return {
    client: createLiveFeishuSheetsClient({
      appId,
      appSecret,
      openApiBaseUrl: credentials.openApiBaseUrl,
    }),
    credentialsDigest: credentialDigest(appId, appSecret, false),
  }
}

export async function loadFeishuInventoryContext(
  pool: Queryable,
  runtime: FeishuInventoryRuntime,
): Promise<FeishuInventoryContext> {
  const settings = await loadFeishuInventorySettingsRow(pool)
  if (!settings?.source_url.trim()) badRequest('请先配置飞书库存与在途来源表和匹配规则')
  const { rules, legacyTemplate } = await resolveStoredRules(pool, settings)
  const reader = await loadFeishuInventoryReader(pool, runtime)
  return {
    settings,
    template: sourceTemplate(settings, rules),
    sourceRules: rules,
    legacyTemplateId: legacyTemplate?.id ?? null,
    ...reader,
  }
}

export async function getFeishuInventorySettings(
  pool: Queryable,
  runtime: FeishuInventoryRuntime,
): Promise<FeishuInventoryPublicSettings> {
  const [settings, credentials] = await Promise.all([
    loadFeishuInventorySettingsRow(pool),
    resolvedCredentials(pool, runtime),
  ])
  let template: InventoryImportTemplate | null = null
  let rules: FeishuInventorySourceRules | null = null
  if (settings?.source_url.trim() && (settings.source_rules !== null || settings.template_id)) {
    const resolved = await resolveStoredRules(pool, settings, false)
    template = resolved.legacyTemplate
    rules = resolved.rules
  }
  const canUseInjectedReader = Boolean(runtime.readWorkbook && injectedReaderAllowed(runtime))
  const hasLiveCredentials = Boolean(credentials.appId?.trim() && credentials.appSecret?.trim())
  return {
    configured: Boolean(
      settings?.source_url.trim()
      && rules
      && Object.keys(rules.sheetProductMappings).length
      && Object.keys(rules.warehouseMappings).length,
    ),
    sourceUrl: settings?.source_url ?? null,
    templateId: settings?.template_id ?? null,
    template,
    rules,
    credentialsConfigured: canUseInjectedReader || hasLiveCredentials,
    documentTitle: settings?.document_title ?? null,
    revision: settings?.revision ?? null,
    lastReadAt: iso(settings?.last_read_at),
    lastReadStatus: publicStatus(settings?.last_read_status),
    lastReadError: settings?.last_read_error ?? null,
    lastSyncAt: iso(settings?.last_sync_at),
    lastSyncStatus: publicStatus(settings?.last_sync_status),
    lastSyncError: settings?.last_sync_error ?? null,
    lastSnapshotId: settings?.last_snapshot_id ?? null,
  }
}

async function withSettingsTransaction<T>(
  pool: Queryable,
  work: (client: Queryable) => Promise<T>,
): Promise<T> {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
  } catch (error) {
    client.release(error)
    throw error
  }
  let result: T
  try {
    result = await work(client)
  } catch (error) {
    try {
      await client.query('rollback')
    } catch (rollbackError) {
      const aggregate = new AggregateError([error, rollbackError], '飞书库存配置事务失败且无法回滚')
      client.release(aggregate)
      throw aggregate
    }
    client.release()
    throw error
  }
  try {
    await client.query('commit')
  } catch (error) {
    client.release(error)
    throw new HttpError(500, '配置保存结果状态不确定，请勿重复提交，请刷新页面确认', {
      code: 'STOKA_COMMIT_OUTCOME_UNKNOWN',
      retryable: false,
    })
  }
  client.release()
  return result
}

function expectedRevision(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    badRequest('配置版本格式不正确，请刷新后重试')
  }
  return value.trim()
}

async function clearFeishuInventoryPreviews(client: Queryable): Promise<void> {
  await client.query('delete from feishu_inventory_previews')
  await client.query('delete from feishu_inventory_source_previews')
}

export async function saveFeishuInventoryConnection(
  pool: Queryable,
  userId: string | undefined,
  input: {
    sourceUrl?: unknown
    expectedRevision?: unknown
  },
): Promise<FeishuInventorySettingsRow> {
  if (typeof input.sourceUrl !== 'string') badRequest('请粘贴完整的飞书电子表格链接')
  const sourceUrl = parseFeishuSheetsLocator(input.sourceUrl).sourceUrl
  const revision = expectedRevision(input.expectedRevision)

  return withSettingsTransaction(pool, async (client) => {
    const currentResult = await client.query<FeishuInventorySettingsRow>(
      'select * from feishu_inventory_settings where id = $1 for update',
      [FEISHU_INVENTORY_SETTING_ID],
    )
    const current = currentResult.rows[0] ?? null
    if ((!current && revision !== null) || (current && current.revision !== revision)) {
      throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    }
    if (current?.source_url === sourceUrl) return current

    const nextRevision = randomUUID()
    let saved: FeishuInventorySettingsRow | undefined
    if (current) {
      const result = await client.query<FeishuInventorySettingsRow>(
        `update feishu_inventory_settings
         set source_url = $2,
             template_id = null,
             source_rules = null,
             revision = $3,
             document_title = null,
             last_read_at = null,
             last_read_status = null,
             last_read_error = null,
             last_sync_at = null,
             last_sync_status = null,
             last_sync_error = null,
             last_snapshot_id = null,
             updated_by = $4,
             updated_at = now()
         where id = $1 and revision = $5
         returning *`,
        [FEISHU_INVENTORY_SETTING_ID, sourceUrl, nextRevision, userId ?? null, revision],
      )
      saved = result.rows[0]
      if (!saved) throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    } else {
      try {
        const result = await client.query<FeishuInventorySettingsRow>(
          `insert into feishu_inventory_settings
            (id, source_url, template_id, source_rules, revision, updated_by)
           values ($1, $2, null, null, $3, $4)
           returning *`,
          [FEISHU_INVENTORY_SETTING_ID, sourceUrl, nextRevision, userId ?? null],
        )
        saved = result.rows[0]
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
          throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
        }
        throw error
      }
    }
    if (!saved) throw new Error('无法保存飞书库存与在途来源链接')
    await clearFeishuInventoryPreviews(client)
    await logOperation(client, {
      userId,
      actionType: current ? 'update_connection' : 'create_connection',
      objectType: 'feishu_inventory_settings',
      objectId: FEISHU_INVENTORY_SETTING_ID,
      oldValue: current ? { sourceUrl: current.source_url, revision: current.revision } : null,
      newValue: { sourceUrl, revision: nextRevision },
    })
    return saved
  })
}

export async function saveFeishuInventorySettings(
  pool: Queryable,
  userId: string | undefined,
  input: {
    sourceUrl?: unknown
    rules?: unknown
    expectedRevision?: unknown
  },
): Promise<FeishuInventorySettingsRow> {
  if (typeof input.sourceUrl !== 'string') badRequest('请粘贴完整的飞书电子表格链接')
  const sourceUrl = parseFeishuSheetsLocator(input.sourceUrl).sourceUrl
  const revision = expectedRevision(input.expectedRevision)

  return withSettingsTransaction(pool, async (client) => {
    const currentResult = await client.query<FeishuInventorySettingsRow>(
      'select * from feishu_inventory_settings where id = $1 for update',
      [FEISHU_INVENTORY_SETTING_ID],
    )
    const current = currentResult.rows[0] ?? null
    if ((!current && revision !== null) || (current && current.revision !== revision)) {
      throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    }
    const rules = await normalizeSourceRules(client, input.rules)

    if (current && current.source_url === sourceUrl && current.source_rules !== null) {
      const currentRules = hydrateStoredSourceRules(current.source_rules)
      if (feishuInventorySourceRulesDigest(currentRules) === feishuInventorySourceRulesDigest(rules)) return current
    }
    const nextRevision = randomUUID()
    let saved: FeishuInventorySettingsRow | undefined
    if (current) {
      const result = await client.query<FeishuInventorySettingsRow>(
        `update feishu_inventory_settings
         set source_url = $2,
             template_id = null,
             source_rules = $3,
             revision = $4,
             document_title = null,
             last_read_at = null,
             last_read_status = null,
             last_read_error = null,
             last_sync_at = null,
             last_sync_status = null,
             last_sync_error = null,
             last_snapshot_id = null,
             updated_by = $5,
             updated_at = now()
         where id = $1 and revision = $6
         returning *`,
        [FEISHU_INVENTORY_SETTING_ID, sourceUrl, JSON.stringify(rules), nextRevision, userId ?? null, revision],
      )
      saved = result.rows[0]
      if (!saved) throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    } else {
      try {
        const result = await client.query<FeishuInventorySettingsRow>(
          `insert into feishu_inventory_settings
            (id, source_url, template_id, source_rules, revision, updated_by)
           values ($1, $2, null, $3, $4, $5)
           returning *`,
          [FEISHU_INVENTORY_SETTING_ID, sourceUrl, JSON.stringify(rules), nextRevision, userId ?? null],
        )
        saved = result.rows[0]
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
          throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
        }
        throw error
      }
    }
    if (!saved) throw new Error('无法保存飞书库存与在途配置')
    await clearFeishuInventoryPreviews(client)
    await logOperation(client, {
      userId,
      actionType: current ? 'update' : 'create',
      objectType: 'feishu_inventory_settings',
      objectId: FEISHU_INVENTORY_SETTING_ID,
      oldValue: current ? { sourceUrl: current.source_url, rules: current.source_rules, revision: current.revision } : null,
      newValue: { sourceUrl, rules, revision: nextRevision },
    })
    return saved
  })
}

function errorText(value: string | null | undefined): string | null {
  const text = value?.trim()
  return text ? text.slice(0, 2_000) : null
}

export async function recordFeishuInventoryReadResult(
  pool: Queryable,
  input: {
    settingsRevision: string
    status: 'success' | 'failed'
    documentTitle?: string | null
    error?: string | null
  },
): Promise<boolean> {
  const result = await pool.query(
    `update feishu_inventory_settings
     set document_title = case when $3 = 'success' then $4 else document_title end,
         last_read_at = case when $3 = 'success' then now() else last_read_at end,
         last_read_status = $3,
         last_read_error = $5
     where id = $1 and revision = $2`,
    [
      FEISHU_INVENTORY_SETTING_ID,
      input.settingsRevision,
      input.status,
      input.status === 'success' ? input.documentTitle?.trim() || null : null,
      input.status === 'failed' ? errorText(input.error) : null,
    ],
  )
  return Boolean(result.rowCount)
}

export async function recordFeishuInventorySyncResult(
  pool: Queryable,
  input: {
    settingsRevision: string
    status: 'success' | 'failed'
    snapshotId?: string | null
    error?: string | null
  },
): Promise<boolean> {
  const result = await pool.query(
    `update feishu_inventory_settings
     set last_sync_at = case when $3 = 'success' then now() else last_sync_at end,
         last_sync_status = $3,
         last_sync_error = $4,
         last_snapshot_id = case when $3 = 'success' then $5 else last_snapshot_id end
     where id = $1 and revision = $2`,
    [
      FEISHU_INVENTORY_SETTING_ID,
      input.settingsRevision,
      input.status,
      input.status === 'failed' ? errorText(input.error) : null,
      input.status === 'success' ? input.snapshotId?.trim() || null : null,
    ],
  )
  return Boolean(result.rowCount)
}
