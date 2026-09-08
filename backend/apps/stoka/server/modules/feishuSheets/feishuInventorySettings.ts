import { createHash, randomUUID } from 'node:crypto'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  createInventoryImportTemplate,
  getInventoryImportTemplate,
  type InventoryImportTemplate,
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

export type FeishuInventoryPublicSettings = {
  configured: boolean
  sourceUrl: string | null
  templateId: string | null
  template: InventoryImportTemplate | null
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
  if (!settings?.source_url.trim() || !settings.template_id) {
    badRequest('请先配置飞书库存与在途来源表和导入模板')
  }
  // Keep the same settings -> template -> stored credentials order used by
  // confirmation locks so settings edits cannot form an inverse lock cycle.
  const template = await getInventoryImportTemplate(pool, settings.template_id)
  const reader = await loadFeishuInventoryReader(pool, runtime)
  return { settings, template, ...reader }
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
  if (settings?.template_id) {
    template = await getInventoryImportTemplate(pool, settings.template_id)
  }
  const canUseInjectedReader = Boolean(runtime.readWorkbook && injectedReaderAllowed(runtime))
  const hasLiveCredentials = Boolean(credentials.appId?.trim() && credentials.appSecret?.trim())
  return {
    configured: Boolean(settings?.source_url.trim() && settings.template_id && template),
    sourceUrl: settings?.source_url ?? null,
    templateId: settings?.template_id ?? null,
    template,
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

export async function saveFeishuInventorySettings(
  pool: Queryable,
  userId: string | undefined,
  input: {
    sourceUrl?: unknown
    templateId?: unknown
    templateDraft?: unknown
    expectedRevision?: unknown
  },
): Promise<FeishuInventorySettingsRow> {
  if (typeof input.sourceUrl !== 'string') badRequest('请粘贴完整的飞书电子表格链接')
  const sourceUrl = parseFeishuSheetsLocator(input.sourceUrl).sourceUrl
  const revision = expectedRevision(input.expectedRevision)
  const templateId = typeof input.templateId === 'string' ? input.templateId.trim() : ''
  const hasTemplateDraft = input.templateDraft !== undefined && input.templateDraft !== null
  if (Boolean(templateId) === hasTemplateDraft) {
    badRequest('请选择一个现有模板，或将修改后的映射另存为新模板')
  }

  return withSettingsTransaction(pool, async (client) => {
    const currentResult = await client.query<FeishuInventorySettingsRow>(
      'select * from feishu_inventory_settings where id = $1 for update',
      [FEISHU_INVENTORY_SETTING_ID],
    )
    const current = currentResult.rows[0] ?? null
    if ((!current && revision !== null) || (current && current.revision !== revision)) {
      throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    }

    const template = hasTemplateDraft
      ? await createInventoryImportTemplate(client, userId, {
          ...(input.templateDraft as Record<string, unknown>),
          isDefault: false,
        })
      : await getInventoryImportTemplate(client, templateId)
    if (!hasTemplateDraft && current && current.source_url === sourceUrl && current.template_id === template.id) {
      return current
    }
    const nextRevision = randomUUID()
    let saved: FeishuInventorySettingsRow | undefined
    if (current) {
      const result = await client.query<FeishuInventorySettingsRow>(
        `update feishu_inventory_settings
         set source_url = $2,
             template_id = $3,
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
        [FEISHU_INVENTORY_SETTING_ID, sourceUrl, template.id, nextRevision, userId ?? null, revision],
      )
      saved = result.rows[0]
      if (!saved) throw new HttpError(409, '飞书库存与在途配置已被其他人更新，请刷新后重新保存')
    } else {
      try {
        const result = await client.query<FeishuInventorySettingsRow>(
          `insert into feishu_inventory_settings
            (id, source_url, template_id, revision, updated_by)
           values ($1, $2, $3, $4, $5)
           returning *`,
          [FEISHU_INVENTORY_SETTING_ID, sourceUrl, template.id, nextRevision, userId ?? null],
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
    await client.query('delete from feishu_inventory_previews')
    await logOperation(client, {
      userId,
      actionType: current ? 'update' : 'create',
      objectType: 'feishu_inventory_settings',
      objectId: FEISHU_INVENTORY_SETTING_ID,
      oldValue: current ? { sourceUrl: current.source_url, templateId: current.template_id, revision: current.revision } : null,
      newValue: { sourceUrl, templateId: template.id, revision: nextRevision },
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
