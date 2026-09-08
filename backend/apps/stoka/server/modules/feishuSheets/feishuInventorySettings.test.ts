import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'
import {
  getFeishuInventorySettings,
  loadFeishuInventoryContext,
  loadFeishuInventoryReader,
  recordFeishuInventoryReadResult,
  recordFeishuInventorySyncResult,
  saveFeishuInventorySettings,
  type FeishuInventoryRuntime,
} from './feishuInventorySettings.js'

const sourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/RqPlwz2BQiqmSakAbo8cnZuNnwg?sheet=1kOJyy'

function workbook(): FeishuSheetsWorkbook {
  return {
    spreadsheetToken: 'sheet-token',
    title: '库存与在途',
    sourceUrl,
    revision: 7,
    sheets: [],
  }
}

function runtime(overrides: Partial<FeishuInventoryRuntime> = {}): FeishuInventoryRuntime {
  return {
    nodeEnv: 'test',
    credentialsRuntime: {
      mode: 'live',
      appId: 'cli_test_inventory',
      appSecret: 'test-secret-inventory',
      openApiBaseUrl: 'https://open.feishu.cn',
    },
    readWorkbook: vi.fn(async () => workbook()),
    ...overrides,
  }
}

async function defaultTemplateId(pool: Awaited<ReturnType<typeof createTestPool>>) {
  const result = await pool.query<{ id: string }>(
    'select id from inventory_import_templates where is_default = true order by id limit 1',
  )
  return result.rows[0].id
}

describe('Feishu inventory settings', () => {
  it('returns an unconfigured public state without exposing application credentials', async () => {
    const pool = await createTestPool(true)
    const settings = await getFeishuInventorySettings(pool, runtime())

    expect(settings).toEqual({
      configured: false,
      sourceUrl: null,
      templateId: null,
      template: null,
      credentialsConfigured: true,
      documentTitle: null,
      revision: null,
      lastReadAt: null,
      lastReadStatus: null,
      lastReadError: null,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSyncError: null,
      lastSnapshotId: null,
    })
    expect(JSON.stringify(settings)).not.toContain('test-secret-inventory')
    expect(JSON.stringify(settings)).not.toContain('cli_test_inventory')
  })

  it('saves a normalized source with optimistic concurrency and loads the bound context', async () => {
    const pool = await createTestPool(true)
    const templateId = await defaultTemplateId(pool)
    const reader = runtime()

    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&unused=yes#ignored`,
      templateId,
      expectedRevision: null,
    })
    const context = await loadFeishuInventoryContext(pool, reader)
    const settings = await getFeishuInventorySettings(pool, reader)

    expect(saved.source_url).toBe(sourceUrl)
    expect(context.settings.revision).toBe(saved.revision)
    expect(context.template.id).toBe(templateId)
    expect(context.credentialsDigest).toMatch(/^[a-f0-9]{64}$/)
    await expect(context.client.readWorkbook(sourceUrl)).resolves.toMatchObject({ title: '库存与在途' })
    expect(settings).toMatchObject({ configured: true, sourceUrl, templateId, revision: saved.revision })

    await expect(saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      templateId,
      expectedRevision: null,
    })).rejects.toMatchObject({ status: 409 })
  })

  it('keeps revision, successful status, preview, and audit unchanged for an idempotent save', async () => {
    const pool = await createTestPool(true)
    const templateId = await defaultTemplateId(pool)
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      templateId,
      expectedRevision: null,
    })
    await pool.query(
      `update feishu_inventory_settings
       set document_title = '已成功读取',
           last_read_at = '2026-09-01T01:02:03Z',
           last_read_status = 'success',
           last_sync_at = '2026-09-02T02:03:04Z',
           last_sync_status = 'success',
           last_snapshot_id = 'SNAPSHOT-SUCCESS'
       where id = 'default'`,
    )
    await pool.query(
      `insert into feishu_inventory_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, template_id, template_rule_digest, inventory_digest, expires_at)
       values ('preview-kept', 'USER-ADMIN', $1, 'credentials', 'source', 7, $2, 'template', 'inventory', '2099-01-01T00:00:00Z')`,
      [saved.revision, templateId],
    )
    const auditBefore = Number((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'feishu_inventory_settings'",
    )).rows[0].count)

    const unchanged = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&ignored=yes#fragment`,
      templateId,
      expectedRevision: saved.revision,
    })
    const settings = await getFeishuInventorySettings(pool, runtime())
    const preview = await pool.query<{ token_hash: string }>(
      "select token_hash from feishu_inventory_previews where token_hash = 'preview-kept'",
    )
    const auditAfter = Number((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'feishu_inventory_settings'",
    )).rows[0].count)

    expect(unchanged.revision).toBe(saved.revision)
    expect(settings).toMatchObject({
      revision: saved.revision,
      documentTitle: '已成功读取',
      lastReadAt: '2026-09-01T01:02:03.000Z',
      lastReadStatus: 'success',
      lastSyncAt: '2026-09-02T02:03:04.000Z',
      lastSyncStatus: 'success',
      lastSnapshotId: 'SNAPSHOT-SUCCESS',
    })
    expect(preview.rows).toEqual([{ token_hash: 'preview-kept' }])
    expect(auditAfter).toBe(auditBefore)
  })

  it('creates mapping changes as a new non-default template in the same transaction', async () => {
    const pool = await createTestPool(true)
    const existing = await getFeishuInventorySettings(pool, runtime())
    expect(existing.configured).toBe(false)
    const countBefore = Number((await pool.query<{ count: number }>('select count(*)::int as count from inventory_import_templates')).rows[0].count)

    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      expectedRevision: null,
      templateDraft: {
        name: '飞书库存映射测试',
        isDefault: true,
        totalRowPolicy: 'ignore',
        sheetProductMappings: { 土维艺: 'SKU-001' },
        ignoredSheetNames: [],
        warehouseColumn: 'B',
        quantityColumn: 'C',
        dataStartRow: 3,
        quantityUnit: 'ton',
        warehouseMappings: { SHANGHAI: 'WH-001' },
      },
    })
    const created = await pool.query<{ is_default: boolean }>(
      'select is_default from inventory_import_templates where id = $1',
      [saved.template_id],
    )
    const countAfter = Number((await pool.query<{ count: number }>('select count(*)::int as count from inventory_import_templates')).rows[0].count)

    expect(created.rows[0].is_default).toBe(false)
    expect(countAfter).toBe(countBefore + 1)
  })

  it('keeps the most recent successful timestamps and snapshot when later attempts fail', async () => {
    const pool = await createTestPool(true)
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      templateId: await defaultTemplateId(pool),
      expectedRevision: null,
    })
    await pool.query(
      `update feishu_inventory_settings
       set document_title = '已成功读取',
           last_read_at = '2026-09-01T01:02:03Z',
           last_read_status = 'success',
           last_sync_at = '2026-09-02T02:03:04Z',
           last_sync_status = 'success',
           last_snapshot_id = 'SNAPSHOT-SUCCESS'
       where id = 'default'`,
    )

    await recordFeishuInventoryReadResult(pool, {
      settingsRevision: saved.revision,
      status: 'failed',
      error: '读取失败',
    })
    await recordFeishuInventorySyncResult(pool, {
      settingsRevision: saved.revision,
      status: 'failed',
      error: '同步失败',
    })
    const settings = await getFeishuInventorySettings(pool, runtime())

    expect(settings).toMatchObject({
      documentTitle: '已成功读取',
      lastReadAt: '2026-09-01T01:02:03.000Z',
      lastReadStatus: 'failed',
      lastReadError: '读取失败',
      lastSyncAt: '2026-09-02T02:03:04.000Z',
      lastSyncStatus: 'failed',
      lastSyncError: '同步失败',
      lastSnapshotId: 'SNAPSHOT-SUCCESS',
    })
  })

  it('binds injected previews to stored credentials and rejects injected readers outside development and test', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into feishu_bitable_settings (id, app_id, app_secret, field_mapping_json)
       values ('default', 'stored-app', 'stored-secret-a', '{}'::jsonb)`,
    )
    const first = await loadFeishuInventoryReader(pool, runtime({ credentialsRuntime: {
      mode: 'live', openApiBaseUrl: 'https://open.feishu.cn',
    } }))
    await pool.query("update feishu_bitable_settings set app_secret = 'stored-secret-b' where id = 'default'")
    const second = await loadFeishuInventoryReader(pool, runtime({ credentialsRuntime: {
      mode: 'live', openApiBaseUrl: 'https://open.feishu.cn',
    } }))

    expect(first.credentialsDigest).not.toBe(second.credentialsDigest)
    await expect(loadFeishuInventoryReader(pool, runtime({ nodeEnv: 'staging' })))
      .rejects.toMatchObject({ status: 500 })
  })
})
