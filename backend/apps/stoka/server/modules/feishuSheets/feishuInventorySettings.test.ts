import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'
import {
  getFeishuInventorySettings,
  loadFeishuInventoryContext,
  loadFeishuInventoryReader,
  recordFeishuInventoryReadResult,
  recordFeishuInventorySyncResult,
  saveFeishuInventoryConnection,
  saveFeishuInventorySettings,
  type FeishuInventoryRuntime,
} from './feishuInventorySettings.js'

const sourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/RqPlwz2BQiqmSakAbo8cnZuNnwg?sheet=1kOJyy'
const changedSourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/ChangedInventorySource?sheet=newSheet'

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

const sourceRules = {
  totalRowPolicy: 'ignore' as const,
  sheetProductMappings: { 土维艺: 'SKU-001' },
  ignoredSheetNames: [] as string[],
  warehouseMappings: { SHANGHAI: 'WH-001' },
}

describe('Feishu inventory settings', () => {
  it('returns an unconfigured public state without exposing application credentials', async () => {
    const pool = await createTestPool(true)
    const settings = await getFeishuInventorySettings(pool, runtime())

    expect(settings).toEqual({
      configured: false,
      sourceUrl: null,
      rules: null,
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

  it('persists a canonical source link before mappings are configured and returns it after reload', async () => {
    const pool = await createTestPool(true)

    const saved = await saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&unused=yes#ignored`,
      expectedRevision: null,
    })
    const reloaded = await getFeishuInventorySettings(pool, runtime())

    expect(saved).toMatchObject({ source_url: sourceUrl, source_rules: null })
    expect(reloaded).toMatchObject({
      configured: false,
      sourceUrl,
      rules: null,
      revision: saved.revision,
    })
  })

  it('keeps source mappings, source status, receipts, revision, and audit on a canonical same-link save', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into feishu_inventory_settings
        (id, source_url, source_rules, revision, document_title, last_read_at,
         last_read_status, last_sync_at, last_sync_status, last_snapshot_id, updated_by)
       values ('default', $1, $2::jsonb, 'legacy-revision', '旧来源标题', '2026-09-01T01:02:03Z',
         'success', '2026-09-02T02:03:04Z', 'success', 'OLD-SNAPSHOT', 'USER-ADMIN')`,
      [sourceUrl, JSON.stringify(sourceRules)],
    )

    await pool.query(
      `insert into feishu_inventory_source_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, source_rules_digest, inventory_digest, expires_at)
       values ('source-kept', 'USER-ADMIN', 'legacy-revision', 'credentials', 'source', 1,
         'rules', 'inventory', '2099-01-01T00:00:00Z')`,
    )
    const auditBefore = Number((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'feishu_inventory_settings'",
    )).rows[0].count)

    const unchanged = await saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&tracking=ignored#ignored`,
      expectedRevision: 'legacy-revision',
    })
    const settings = await getFeishuInventorySettings(pool, runtime())
    const previewCounts = await Promise.all([
      pool.query<{ count: number }>('select count(*)::int as count from feishu_inventory_source_previews'),
    ])
    const auditAfter = Number((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'feishu_inventory_settings'",
    )).rows[0].count)

    expect(unchanged.revision).toBe('legacy-revision')
    expect(settings).toMatchObject({
      configured: true,
      revision: 'legacy-revision',
      documentTitle: '旧来源标题',
      lastReadStatus: 'success',
      lastSyncStatus: 'success',
      lastSnapshotId: 'OLD-SNAPSHOT',
    })
    expect(previewCounts.map((result) => Number(result.rows[0].count))).toEqual([1])
    expect(auditAfter).toBe(auditBefore)
  })

  it('clears source rules, statuses, and receipts when the source link changes without writing inventory', async () => {
    const pool = await createTestPool(true)
    const current = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: sourceRules,
      expectedRevision: null,
    })
    await pool.query(
      `update feishu_inventory_settings
       set document_title = '当前来源', last_read_at = '2026-09-01T01:02:03Z', last_read_status = 'success',
           last_sync_at = '2026-09-02T02:03:04Z', last_sync_status = 'success', last_snapshot_id = 'OLD-SNAPSHOT'`,
    )
    await pool.query(
      `insert into feishu_inventory_source_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, source_rules_digest, inventory_digest, expires_at)
       values ('source-cleared', 'USER-ADMIN', $1, 'credentials', 'source', 7, 'rules', 'inventory', '2099-01-01T00:00:00Z')`,
      [current.revision],
    )

    const inventoryBefore = (await pool.query('select * from inventories order by id')).rows

    const changed = await saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl: changedSourceUrl,
      expectedRevision: current.revision,
    })
    const settings = await getFeishuInventorySettings(pool, runtime())
    const receiptCounts = await Promise.all([
      pool.query<{ count: number }>('select count(*)::int as count from feishu_inventory_source_previews'),
    ])

    expect(changed.revision).not.toBe(current.revision)
    expect(settings).toMatchObject({
      configured: false,
      sourceUrl: changedSourceUrl,
      rules: null,
      documentTitle: null,
      lastReadAt: null,
      lastReadStatus: null,
      lastSyncAt: null,
      lastSyncStatus: null,
      lastSnapshotId: null,
    })
    expect(receiptCounts.map((result) => Number(result.rows[0].count))).toEqual([0])
    expect((await pool.query('select * from inventories order by id')).rows).toEqual(inventoryBefore)
  })

  it('rejects stale connection revisions for both same and changed source links', async () => {
    const pool = await createTestPool(true)
    const first = await saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl,
      expectedRevision: null,
    })
    const second = await saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl: changedSourceUrl,
      expectedRevision: first.revision,
    })

    await expect(saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl: changedSourceUrl,
      expectedRevision: first.revision,
    })).rejects.toMatchObject({ status: 409 })
    await expect(saveFeishuInventoryConnection(pool, 'USER-ADMIN', {
      sourceUrl,
      expectedRevision: first.revision,
    })).rejects.toMatchObject({ status: 409 })
    expect((await getFeishuInventorySettings(pool, runtime())).revision).toBe(second.revision)
  })

  it('saves a normalized source with optimistic concurrency and loads the bound context', async () => {
    const pool = await createTestPool(true)
    const reader = runtime()

    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&unused=yes#ignored`,
      rules: sourceRules,
      expectedRevision: null,
    })
    const context = await loadFeishuInventoryContext(pool, reader)
    const settings = await getFeishuInventorySettings(pool, reader)

    expect(saved.source_url).toBe(sourceUrl)
    expect(context.settings.revision).toBe(saved.revision)
    expect(context.template.id).toBe(`feishu-source:${saved.revision}`)
    expect(context.sourceRules).toEqual(sourceRules)
    expect(context.credentialsDigest).toMatch(/^[a-f0-9]{64}$/)
    await expect(context.client.readWorkbook(sourceUrl)).resolves.toMatchObject({ title: '库存与在途' })
    expect(settings).toMatchObject({
      configured: true,
      sourceUrl,
      rules: sourceRules,
      revision: saved.revision,
    })

    await expect(saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: sourceRules,
      expectedRevision: null,
    })).rejects.toMatchObject({ status: 409 })
  })

  it('keeps revision, successful status, preview, and audit unchanged for an idempotent save', async () => {
    const pool = await createTestPool(true)
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: sourceRules,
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
      `insert into feishu_inventory_source_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, source_rules_digest, inventory_digest, expires_at)
       values ('preview-kept', 'USER-ADMIN', $1, 'credentials', 'source', 7, 'rules', 'inventory', '2099-01-01T00:00:00Z')`,
      [saved.revision],
    )
    const auditBefore = Number((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_type = 'feishu_inventory_settings'",
    )).rows[0].count)

    const unchanged = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: `${sourceUrl}&ignored=yes#fragment`,
      rules: {
        ...sourceRules,
        warehouseMappings: { ' shanghai ': 'WH-001' },
      },
      expectedRevision: saved.revision,
    })
    const settings = await getFeishuInventorySettings(pool, runtime())
    const preview = await pool.query<{ token_hash: string }>(
      "select token_hash from feishu_inventory_source_previews where token_hash = 'preview-kept'",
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

  it('saves first-use mappings when the old upload template table does not exist', async () => {
    const pool = await createTestPool(true)
    const tables = await pool.query("select table_name from information_schema.tables where table_schema='public' and table_name='inventory_import_templates'")
    expect(tables.rows).toEqual([])
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl, expectedRevision: null, rules: sourceRules,
    })
    const context = await loadFeishuInventoryContext(pool, runtime())
    expect(saved).not.toHaveProperty('template_id')
    expect(saved.source_rules).toEqual(sourceRules)
    expect(context.sourceRules).toEqual(sourceRules)
    expect(await getFeishuInventorySettings(pool, runtime())).not.toHaveProperty('templateId')
  })

  it('returns stale mapped ids so an administrator can repair a disabled product mapping', async () => {
    const pool = await createTestPool(true)
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: sourceRules,
      expectedRevision: null,
    })
    await pool.query("update products set status = 'inactive' where id = 'SKU-001'")

    const stale = await getFeishuInventorySettings(pool, runtime())
    expect(stale).toMatchObject({ configured: true, rules: sourceRules, revision: saved.revision })
    await expect(loadFeishuInventoryContext(pool, runtime())).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/未启用/),
    })

    const repaired = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: {
        ...sourceRules,
        sheetProductMappings: { 土维艺: 'SKU-002' },
      },
      expectedRevision: saved.revision,
    })
    expect(repaired.revision).not.toBe(saved.revision)
    expect((await getFeishuInventorySettings(pool, runtime())).rules?.sheetProductMappings)
      .toEqual({ 土维艺: 'SKU-002' })
  })

  it('returns a repairable unconfigured state without falling back to retired template settings', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into feishu_inventory_settings (id, source_url, source_rules, revision)
       values ('default', $1, null, 'unconfigured-revision')`, [sourceUrl],
    )
    await expect(getFeishuInventorySettings(pool, runtime())).resolves.toMatchObject({
      configured: false, sourceUrl, rules: null, revision: 'unconfigured-revision',
    })
    await expect(loadFeishuInventoryContext(pool, runtime())).rejects.toMatchObject({ status: 400 })
  })

  it('keeps the most recent successful timestamps and snapshot when later attempts fail', async () => {
    const pool = await createTestPool(true)
    const saved = await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl,
      rules: sourceRules,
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
      `insert into feishu_inventory_settings (id, app_id, app_secret, source_url, revision)
       values ('default', 'stored-app', 'stored-secret-a', '', 'rev-1')`,
    )
    const first = await loadFeishuInventoryReader(pool, runtime({ credentialsRuntime: {
      mode: 'live', openApiBaseUrl: 'https://open.feishu.cn',
    } }))
    await pool.query("update feishu_inventory_settings set app_secret = 'stored-secret-b' where id = 'default'")
    const second = await loadFeishuInventoryReader(pool, runtime({ credentialsRuntime: {
      mode: 'live', openApiBaseUrl: 'https://open.feishu.cn',
    } }))

    expect(first.credentialsDigest).not.toBe(second.credentialsDigest)
    await expect(loadFeishuInventoryReader(pool, runtime({ nodeEnv: 'staging' })))
      .rejects.toMatchObject({ status: 500 })
  })
})
