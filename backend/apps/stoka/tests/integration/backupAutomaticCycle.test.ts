// @vitest-environment node
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createPostgresAutomaticBackupLock, runAutomaticBackupCycle } from '../../server/modules/backup/backupService'
import type { Queryable, TransactionCapable } from '../../server/shared/types'
import { updateProduct } from '../../server/modules/masterData/masterDataService'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createBackupFixtureProduct, loginAdmin, registerBackupTestFixture } from './backupTestFixture'
import { createReusableAdvisoryLockPool, createSharedAutomaticBackupLockInstances, missingAdvisoryRow } from './backupTestFaultFixtures'

const { createApp } = registerBackupTestFixture()

describe('backup api', () => {
  it('fails closed when the default PostgreSQL advisory-lock query fails', async () => {
    const pool = await createTestPool(true)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }

    await expect(runAutomaticBackupCycle(pool, {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    })).rejects.toThrow(/pg_try_advisory_lock/)
    expect(backupFileIo.writeFile).not.toHaveBeenCalled()
  })

  it.each([
    ['query error', new Error('simulated acquisition result loss')],
    ['missing row', missingAdvisoryRow],
    ['undefined result', undefined],
    ['unknown result', 'unexpected'],
  ] as const)(
    'poisons the advisory-lock client after an acquisition %s and uses a fresh connection next',
    async (_label, firstTryOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)

      await expect(lock.tryAcquire()).rejects.toThrow()
      expect(fake.clients[0]?.releaseErrors).toEqual([expect.any(Error)])
      expect(fake.clients[0]?.destroyed).toBe(true)
      if (firstTryOutcome instanceof Error) {
        expect(fake.clients[0]?.releaseErrors[0]).toBe(firstTryOutcome)
      }

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 2])
      await nextLease?.release()
    },
  )

  it.each([false, 'false', 'f'] as const)(
    'normally returns the advisory-lock client only after the explicit false acquisition result %s',
    async (firstTryOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)

      await expect(lock.tryAcquire()).resolves.toBeNull()
      expect(fake.clients[0]?.releaseErrors).toEqual([undefined])
      expect(fake.clients[0]?.destroyed).toBe(false)

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 1])
      await nextLease?.release()
    },
  )

  it.each([
    ['query error', new Error('simulated unlock result loss')],
    ['explicit false result', false],
    ['missing row', missingAdvisoryRow],
    ['undefined result', undefined],
    ['unknown result', 'unexpected'],
  ] as const)(
    'poisons the advisory-lock client after an unlock %s and uses a fresh connection next',
    async (_label, firstUnlockOutcome) => {
      const fake = createReusableAdvisoryLockPool({ firstTryOutcome: true, firstUnlockOutcome })
      const lock = createPostgresAutomaticBackupLock(fake.pool)
      const lease = await lock.tryAcquire()

      await expect(lease?.release()).rejects.toThrow()
      expect(fake.clients[0]?.releaseErrors).toEqual([expect.any(Error)])
      expect(fake.clients[0]?.destroyed).toBe(true)
      if (firstUnlockOutcome instanceof Error) {
        expect(fake.clients[0]?.releaseErrors[0]).toBe(firstUnlockOutcome)
      }

      const nextLease = await lock.tryAcquire()
      expect(nextLease).not.toBeNull()
      expect(fake.connectClientIds).toEqual([1, 2])
      await nextLease?.release()
    },
  )

  it('runs only one protected automatic cycle across independent service instances and releases for the next cycle', async () => {
    const pool = await createTestPool(true)
    vi.resetModules()
    const firstService = await import('../../server/modules/backup/backupService')
    vi.resetModules()
    const secondService = await import('../../server/modules/backup/backupService')
    const lockInstances = createSharedAutomaticBackupLockInstances()
    let releaseFirstWrite!: () => void
    const firstWriteReleased = new Promise<void>((resolve) => { releaseFirstWrite = resolve })
    let markFirstWriteStarted!: () => void
    const firstWriteStarted = new Promise<void>((resolve) => { markFirstWriteStarted = resolve })
    let markSecondWriteStarted!: () => void
    const secondWriteStarted = new Promise<void>((resolve) => { markSecondWriteStarted = resolve })
    let writeCount = 0
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => {
        writeCount += 1
        if (writeCount === 1) {
          markFirstWriteStarted()
          await firstWriteReleased
        }
        if (writeCount === 2) markSecondWriteStarted()
      }),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }
    const firstOptions = {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
      lock: lockInstances.create(),
    }
    const secondOptions = { ...firstOptions, lock: lockInstances.create() }

    const first = firstService.runAutomaticBackupCycle(pool, firstOptions)
    await firstWriteStarted
    const second = secondService.runAutomaticBackupCycle(pool, secondOptions)
    await Promise.race([secondWriteStarted, second.then(() => undefined)])
    releaseFirstWrite()
    const results = await Promise.all([first, second])
    const third = await firstService.runAutomaticBackupCycle(pool, {
      ...firstOptions,
      lock: lockInstances.create(),
    })

    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(2)
    expect(results.filter((result) => result.skipped === true)).toHaveLength(1)
    expect(third.skipped).toBe(false)
    const rows = await pool.query(
      "select id, file_path, status from backup_files where backup_type = 'automatic' order by created_at, id",
    )
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows).toEqual([
      expect.objectContaining({ status: 'completed' }),
      expect.objectContaining({ status: 'completed' }),
    ])
  })

  it('releases the automatic-cycle lock after an unlocked cycle error so a later cycle can run', async () => {
    const pool = await createTestPool(true)
    const connectable = pool as Queryable & TransactionCapable
    const cleanupFailure = new Error('simulated automatic cleanup query failure')
    const throwingPool: Queryable & TransactionCapable = {
      query: (async (text: string, values?: unknown[]) => {
        const normalized = text.replace(/\s+/g, ' ').trim()
        if (
          normalized.includes('from backup_files') &&
          normalized.includes("where backup_type = 'automatic'")
        ) {
          throw cleanupFailure
        }
        return pool.query(text, values)
      }) as Queryable['query'],
      connect: connectable.connect.bind(connectable),
    }
    const lockInstances = createSharedAutomaticBackupLockInstances()
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }
    const options = {
      directory: '/virtual',
      io: backupFileIo,
      now: () => new Date('2026-07-10T02:00:00.000Z'),
      retentionDays: 30,
    }

    await expect(runAutomaticBackupCycle(throwingPool, {
      ...options,
      lock: lockInstances.create(),
    })).rejects.toBe(cleanupFailure)

    await expect(runAutomaticBackupCycle(pool, {
      ...options,
      lock: lockInstances.create(),
    })).resolves.toMatchObject({ skipped: false })
    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(2)
  })

  it('runs the scheduled backup once and removes expired automatic backup files', async () => {
    const pool = await createTestPool(true)
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at, completed_at, message)
       values
        ('BACKUP-EXPIRED', 'expired.json', '/virtual/expired.json', 321, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'automatic',
         'completed', '2026-05-01T02:00:00.000Z', '2026-05-01T02:00:00.000Z', '备份完成')`,
    )

    let scheduledRun: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledRun = task
        return { stop: vi.fn() }
      }),
    }
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: 321 })),
      unlink: vi.fn(async () => undefined),
    }

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-10T02:00:00.000Z'))
    try {
      createApp({
        pool,
        useMemorySession: true,
        backupScheduler: scheduler,
        backupAutomaticLock: createSharedAutomaticBackupLockInstances().create(),
        backupFileIo,
        backupDirectory: '/virtual',
        backupRetentionDays: 30,
        backupNow: () => new Date(),
      } as Parameters<typeof createApp>[0])

      expect(scheduledRun).toEqual(expect.any(Function))
      await scheduledRun?.()
    } finally {
      vi.useRealTimers()
    }

    expect(backupFileIo.writeFile).toHaveBeenCalledTimes(1)
    expect(backupFileIo.unlink).toHaveBeenCalledWith('/virtual/expired.json')
    const automaticBackups = await pool.query(
      `select id, file_path, file_size_bytes, checksum, backup_type, status
       from backup_files
       where backup_type = 'automatic'
       order by created_at`,
    )
    expect(automaticBackups.rows).toHaveLength(1)
    expect(automaticBackups.rows[0]).toMatchObject({
      file_path: expect.stringMatching(/^\/virtual\/automatic-stoka-20260710-020000-[0-9a-f-]{36}\.json$/),
      file_size_bytes: 321,
      checksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      backup_type: 'automatic',
      status: 'completed',
    })
    expect(automaticBackups.rows[0].id).not.toBe('BACKUP-EXPIRED')
  })

  it('persists a failed automatic backup with a P1 alert and audit record', async () => {
    const pool = await createTestPool(true)
    let scheduledRun: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledRun = task
        return { stop: vi.fn() }
      }),
    }
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => {
        throw new Error('simulated disk failure')
      }),
      stat: vi.fn(async () => ({ size: 0 })),
      unlink: vi.fn(async () => undefined),
    }

    let runError: unknown
    let app!: ReturnType<typeof createApp>
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-10T02:00:00.000Z'))
    try {
      app = createApp({
        pool,
        useMemorySession: true,
        backupScheduler: scheduler,
        backupAutomaticLock: createSharedAutomaticBackupLockInstances().create(),
        backupFileIo,
        backupDirectory: '/virtual',
        backupNow: () => new Date(),
      } as Parameters<typeof createApp>[0])

      try {
        await scheduledRun?.()
      } catch (error) {
        runError = error
      }
    } finally {
      vi.useRealTimers()
    }

    const failures = await pool.query(
      `select id, backup_type, status, message
       from backup_files
       where backup_type = 'automatic'`,
    )
    expect(failures.rows).toHaveLength(1)
    expect(failures.rows[0]).toMatchObject({
      backup_type: 'automatic',
      status: 'failed',
      message: '自动备份失败',
    })

    const alerts = await pool.query(
      `select alert_type, risk_level, reason, suggested_action
       from alerts
       where alert_type = 'backup_failure'`,
    )
    expect(alerts.rows).toEqual([
      {
        alert_type: 'backup_failure',
        risk_level: 'P1',
        reason: '自动备份失败',
        suggested_action: '检查备份目录和数据库状态后重试',
      },
    ])

    const logs = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'automatic_backup_failed'`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'automatic_backup_failed',
      object_type: 'backup',
      object_id: failures.rows[0].id,
      new_value: { backupType: 'automatic', status: 'failed' },
    })
    expect(runError).toBeUndefined()

    const server = await createListeningTestServer(app)
    const admin = await loginAdmin(server)
    const visibleAlerts = await admin.get('/api/backups/alerts').expect(200)
    expect(visibleAlerts.body.rows).toEqual([
      expect.objectContaining({
        alert_type: 'backup_failure',
        risk_level: 'P1',
        reason: '自动备份失败',
      }),
    ])

    const nonAdmin = request.agent(server)
    await nonAdmin
      .post('/api/auth/login')
      .send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser })
      .expect(200)
    await nonAdmin.get('/api/backups/alerts').expect(403)
  })

  it('creates and restores a business data backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const adapterFileSha256 = crypto.createHash('sha256').update('test-only XLSX adapter bytes').digest('hex')

    await pool.query(
      `insert into shipment_schedule_snapshots
        (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
         file_sha256, sheet_sources, source_document, is_current, confirmed_by)
       values ('SHIP-SNAPSHOT-SHEETS-BACKUP', '2026-09-07', 2026, 'INV-IMPORT-TPL-BACKUP',
         '备份内模板', $1, $4, $2, $3, false, 'USER-ADMIN')`,
      [
        JSON.stringify({ dataStartRow: 3 }),
        JSON.stringify([
          { sheetId: 'sheet-inventory', sheetName: '库存', sourceType: 'inventory', dataDate: '2026-09-06' },
          { sheetId: 'sheet-transit', sheetName: '在途', sourceType: 'transit', dataDate: '2026-09-07' },
        ]),
        JSON.stringify({ type: 'feishu_sheets', documentTitle: '库存与在途测试表', sourceRevision: 12 }),
        adapterFileSha256,
      ],
    )
    await pool.query(
      `insert into feishu_inventory_settings
        (id, source_url, source_rules, revision, document_title, last_read_status,
         last_sync_status, last_snapshot_id, updated_by)
       values ('singleton', 'https://example.feishu.cn/sheets/test-token', $1,
         'settings-revision-1', '库存与在途测试表', 'success', 'success',
         'SHIP-SNAPSHOT-SHEETS-BACKUP', 'USER-ADMIN')`,
      [JSON.stringify({
        sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
        warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
        ignoredSheetNames: ['说明'],
      })],
    )

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<Record<string, unknown>>>
    }
    expect(backupPayload.tables.feishu_inventory_settings).toEqual([
      expect.objectContaining({
        id: 'singleton',
        revision: 'settings-revision-1',
        source_rules: {
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
          ignoredSheetNames: ['说明'],
        },
      }),
    ])
    expect(backupPayload.tables.inventory_import_templates).toBeUndefined()
    expect(backupPayload.tables.feishu_inventory_previews).toBeUndefined()
    expect(backupPayload.tables.feishu_inventory_source_previews).toBeUndefined()
    expect(backupPayload.tables.shipment_schedule_snapshots).toContainEqual(
      expect.objectContaining({
        id: 'SHIP-SNAPSHOT-SHEETS-BACKUP',
        file_sha256: adapterFileSha256,
        sheet_sources: [
          expect.objectContaining({ sheetName: '库存', dataDate: '2026-09-06' }),
          expect.objectContaining({ sheetName: '在途', dataDate: '2026-09-07' }),
        ],
        source_document: expect.objectContaining({ type: 'feishu_sheets', sourceRevision: 12 }),
      }),
    )
    await createBackupFixtureProduct(pool, { id: 'SKU-TEMP', productCode: 'SKU-TEMP', productName: '临时产品', boxConversionRate: 10 })
    await pool.query(
      `insert into feishu_inventory_source_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, source_rules_digest, current_snapshot_id, inventory_digest, expires_at)
       values ('source-preview-after-backup', 'USER-ADMIN', 'settings-revision-1',
         'credentials-digest', 'source-sha', 12, 'source-rules-digest',
         'SHIP-SNAPSHOT-SHEETS-BACKUP', 'inventory-digest', now() + interval '10 minutes')`,
    )
    await pool.query(
      `update feishu_inventory_settings
       set revision = 'settings-revision-after-backup', document_title = '已修改',
           source_rules = '{"sheetProductMappings":{"已修改":"SKU-002"}}'::jsonb
       where id = 'singleton'`,
    )
    await pool.query(
      `update shipment_schedule_snapshots
       set sheet_sources = '[]'::jsonb, source_document = null
       where id = 'SHIP-SNAPSHOT-SHEETS-BACKUP'`,
    )

    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const result = await pool.query("select 1 from products where id = 'SKU-TEMP'")
    expect(result.rowCount).toBe(0)
    const restoredSeedProduct = await pool.query("select 1 from products where id = 'SKU-001'")
    expect(restoredSeedProduct.rowCount).toBe(1)
    expect((await pool.query("select revision, document_title, source_rules from feishu_inventory_settings where id = 'singleton'")).rows)
      .toEqual([{
        revision: 'settings-revision-1',
        document_title: '库存与在途测试表',
        source_rules: {
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
          ignoredSheetNames: ['说明'],
        },
      }])
    expect((await pool.query(
      "select file_sha256, sheet_sources, source_document from shipment_schedule_snapshots where id = 'SHIP-SNAPSHOT-SHEETS-BACKUP'",
    )).rows).toEqual([{
      file_sha256: adapterFileSha256,
      sheet_sources: [
        { sheetId: 'sheet-inventory', sheetName: '库存', sourceType: 'inventory', dataDate: '2026-09-06' },
        { sheetId: 'sheet-transit', sheetName: '在途', sourceType: 'transit', dataDate: '2026-09-07' },
      ],
      source_document: { type: 'feishu_sheets', documentTitle: '库存与在途测试表', sourceRevision: 12 },
    }])
    expect((await pool.query(
      "select token_hash from feishu_inventory_source_previews where token_hash = 'source-preview-after-backup'",
    )).rowCount).toBe(0)
  })

  it('materializes source rules when restoring a backup from the retired template model', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into feishu_inventory_settings
        (id, source_url, source_rules, revision, updated_by)
       values ('singleton', 'https://example.feishu.cn/sheets/legacy-token',
         '{"sheetProductMappings":{"土维艺":"SKU-001"}}'::jsonb,
         'legacy-settings-revision', 'USER-ADMIN')`,
    )
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const legacyPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<Record<string, unknown>>>
    }
    delete legacyPayload.tables.feishu_inventory_settings[0].source_rules
    legacyPayload.tables.feishu_inventory_settings[0].template_id = 'INV-IMPORT-TPL-AASTAR'
    legacyPayload.tables.inventory_import_templates = [{
      id: 'INV-IMPORT-TPL-AASTAR',
      total_row_policy: 'ignore',
      sheet_product_mappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
      ignored_sheet_names: ['说明'],
      warehouse_column: 'B',
      quantity_column: 'C',
      data_start_row: 3,
      quantity_unit: 'ton',
      warehouse_mappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
    }]
    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(legacyPayload)), 'before-embedded-source-rules.json')
      .expect(201)
    await pool.query(
      `update feishu_inventory_settings
       set source_rules = '{"sheetProductMappings":{"紫维艺":"SKU-002"}}'::jsonb
       where id = 'singleton'`,
    )

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select revision, source_rules from feishu_inventory_settings where id = 'singleton'")).rows)
      .toEqual([{
        revision: 'legacy-settings-revision',
        source_rules: {
          totalRowPolicy: 'ignore',
          sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
          ignoredSheetNames: ['说明'],
          warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
        },
      }])
  })

  it('rejects a backup missing weekly arrival facts instead of silently clearing them', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    delete payload.tables.shipment_schedule_snapshots
    delete payload.tables.shipment_schedule_lines
    const response = await agent.post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'before-weekly-arrivals.json').expect(400)
    expect(response.body.message).toContain('备份不包含周度到货快照')
  })

  it('preserves current catalog rows and ignores retired templates from an older backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const legacyPayload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    legacyPayload.tables.inventory_import_templates = [{
      id: 'INV-IMPORT-TPL-IGNORED',
      name: '已退役模板',
    }]
    delete legacyPayload.tables.product_units
    delete legacyPayload.tables.pending_product_specifications
    await agent.post('/api/product-units').send({ kind: 'package', name: '提' }).expect(201)
    await createBackupFixtureProduct(pool, { id: 'PENDING-LEGACY-RESTORE', productName: '旧备份后维护的待配置产品', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    await createBackupFixtureProduct(pool, { id: 'SKU-LEGACY-TEMP', productCode: 'SKU-LEGACY-TEMP', productName: '待恢复删除产品', boxConversionRate: 10 })

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(legacyPayload)), 'schema-v3-before-template-retirement.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select id from products where id = 'SKU-LEGACY-TEMP'")).rowCount).toBe(0)
    expect((await pool.query("select name from product_units where kind = 'package' and name = '提'")).rows).toEqual([{ name: '提' }])
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'PENDING-LEGACY-RESTORE'")).rows).toEqual([{ lifecycle: 'pending' }])
  })

  it('backs up and restores pending product specifications independently of operational products', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await createBackupFixtureProduct(pool, { id: 'PENDING-BACKUP', productName: '备份待配置产品', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' })
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as { tables: Record<string, Array<Record<string, unknown>>> }
    expect(payload.tables.pending_product_specifications.find((p) => p.id === 'PENDING-BACKUP')).toMatchObject({ lifecycle: 'pending', measure_unit: 'L' })
    expect(payload.tables.products.some((p) => p.id === 'PENDING-BACKUP')).toBe(false)
    await updateProduct(pool, 'USER-ADMIN', 'PENDING-BACKUP', { packageQuantity: 9 })
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query("select package_quantity, lifecycle from pending_product_specifications where id = 'PENDING-BACKUP'")).rows[0]).toMatchObject({ package_quantity: 2, lifecycle: 'pending' })
    expect((await pool.query("select id from products where id = 'PENDING-BACKUP'")).rows).toEqual([])
    const visible = (await agent.get('/api/products').expect(200)).body.rows.filter((p: { id: string }) => p.id === 'PENDING-BACKUP')
    expect(visible).toHaveLength(1)
    expect(visible[0].storage_state).toBe('pending')
  })

  it('keeps existing optional-table restore semantics when the optional table is absent', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    delete payload.tables.actual_pickups
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source)
       values ('PICKUP-OPTIONAL-STALE', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-01', 1, 10, 'posted', 'manual')`,
    )

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'schema-v3-without-optional-pickups.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    expect((await pool.query("select id from actual_pickups where id = 'PICKUP-OPTIONAL-STALE'")).rowCount).toBe(0)
  })
})
