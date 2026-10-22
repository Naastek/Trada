// @vitest-environment node
import { createCurrentFeishuPlanFixture, installCurrentFeishuTestSource } from '../fixtures/feishuSource'
import crypto from 'node:crypto'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { backupTables, recoverStaleRunningBackups, STALE_RUNNING_BACKUP_FAILURE_MESSAGE } from '../../server/modules/backup/backupService'
import { addDays, today } from '../../server/shared/dates'
import { createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'
import { createBackupFixtureProduct, createBusinessBackupTables, loginAdmin, registerBackupTestFixture } from './backupTestFixture'

const { createApp } = registerBackupTestFixture()

describe('backup api', () => {
  const businessBackupTables = createBusinessBackupTables()

  it('rejects backups that still contain retired demand tables', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: {
        ...Object.fromEntries(businessBackupTables.map((table) => [table, []])),
        demand_plans: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'retired-demand-backup.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('requires explicit confirmation text before restoring a backup', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)

    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({}).expect(400)
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: 'restore' }).expect(400)
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
  })

  it('recalculates model outputs after restoring an imported business backup without calculation rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const planStartDate = addDays(today(), 1)
    const planEndDate = addDays(today(), 7)

    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', await installCurrentFeishuTestSource(pool), {
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate,
        planEndDate,
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }
    payload.tables.calculation_runs = []
    payload.tables.coverage_period_cells = []
    payload.tables.allocations = []
    payload.tables.shortages = []
    payload.tables.alerts = []
    payload.tables.warehouse_replenishment_requirements = []

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'business-without-calculation.json')
      .expect(201)

    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const runs = await pool.query<{ count: string }>('select count(*)::text as count from calculation_runs')
    const cells = await pool.query<{ count: string }>('select count(*)::text as count from coverage_period_cells')
    expect(Number(runs.rows[0]?.count ?? 0)).toBeGreaterThan(0)
    expect(Number(cells.rows[0]?.count ?? 0)).toBeGreaterThan(0)
  })

  it('preserves shared plan amplification in backups and defaults legacy backups without rewriting original quantities', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', await installCurrentFeishuTestSource(pool), { id: 'PLAN-BACKUP-AMP', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: today(), planEndDate: addDays(today(), 7), totalQtyTon: 16,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }] })
    const tables: Record<string, Record<string, unknown>[]> = {}
    for (const table of backupTables) tables[table] = (await pool.query(`select * from ${table}`)).rows
    const plan = tables.customer_plans.find((row) => row.id === 'PLAN-BACKUP-AMP')!
    const payload = { schemaVersion: 3, createdAt: new Date().toISOString(), tables }
    for (const invalid of [99, 10000, '100.001', null, true]) {
      plan.amplification_pct = invalid
      await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'invalid-amplification.json').expect(400)
    }
    plan.amplification_pct = '150.00'
    plan.amplification_revision = -1
    await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'invalid-revision.json').expect(400)
    plan.amplification_revision = 2_147_483_647
    await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'exhausted-revision.json').expect(400)
    plan.amplification_revision = 2
    const updated = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'shared-amplification.json').expect(201)
    await agent.post(`/api/backups/${updated.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    let restored = (await pool.query("select amplification_pct, amplification_revision, total_qty_ton from customer_plans where id='PLAN-BACKUP-AMP'")).rows[0]
    expect(Number(restored.amplification_pct)).toBe(150)
    expect(restored.amplification_revision).toBe(2)
    expect(Number(restored.total_qty_ton)).toBe(16)
    delete plan.amplification_pct
    delete plan.amplification_revision
    const legacy = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'legacy-amplification.json').expect(201)
    await agent.post(`/api/backups/${legacy.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    restored = (await pool.query("select amplification_pct, amplification_revision, total_qty_ton from customer_plans where id='PLAN-BACKUP-AMP'")).rows[0]
    expect(Number(restored.amplification_pct)).toBe(100)
    expect(restored.amplification_revision).toBe(0)
    expect(Number(restored.total_qty_ton)).toBe(16)
  })

  it('rejects imported backups with missing tables before restore', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      tables: {
        products: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'missing-tables.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('rejects imported backups that contain excluded auth, audit, or backup tables', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }
    payload.tables.users = []

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'with-users-table.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('rejects imported backups with unsafe column names', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: {
        products: [
          {
            'id") values (1); delete from users; --': 'SKU-BAD',
          },
        ],
        customers: [],
        product_customer_bindings: [],
        product_customer_substitutions: [],
        warehouses: [],
        parameters: [],
        customer_plan_split_templates: [],
        customer_plan_split_template_lines: [],
        customer_plans: [],
        customer_plan_splits: [],
        actual_pickups: [],
        business_calendar_days: [],
        inventories: [],
        inventory_snapshots: [],
        shipments: [],
        calculation_runs: [],
        coverage_period_cells: [],
        allocations: [],
        shortages: [],
        alerts: [],
        warehouse_replenishment_requirements: [],
      },
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'unsafe-column.json')
      .expect(400)

    expect(response.body.message).toBe('备份文件格式不正确')
  })

  it('removes operational backup alerts while validating an imported payload', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])) as Record<string, unknown[]>,
    }
    payload.tables.alerts = [{
      id: 'ALERT-UNTRUSTED-OPERATIONAL',
      alert_type: 'backup_failure',
      risk_level: 'P1',
      reason: '不应进入业务备份',
      suggested_action: '忽略',
    }]

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'with-operational-alert.json')
      .expect(201)
    const normalized = JSON.parse(await readFile(imported.body.row.filePath, 'utf8')) as {
      tables: { alerts: Array<{ alert_type?: string }> }
    }

    expect(normalized.tables.alerts).toEqual([])
  })

  it('does not create a pre-restore backup when the target backup is missing', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/backups/BACKUP_missing/restore')
      .send({ confirmation: '确认恢复' })
      .expect(404)

    expect(response.body.message).toBe('备份文件不存在')
    const backupFiles = await pool.query('select backup_type from backup_files')
    expect(backupFiles.rows).toEqual([])
  })

  it('stores the checksum for the normalized imported backup file body', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const payload = {
      schemaVersion: 3,
      createdAt: new Date().toISOString(),
      tables: Object.fromEntries(businessBackupTables.map((table) => [table, []])),
    }

    const response = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(payload)), 'valid.json')
      .expect(201)
    const fileBody = await readFile(response.body.row.filePath, 'utf8')
    const checksum = crypto.createHash('sha256').update(fileBody).digest('hex')

    expect(response.body.row.checksum).toBe(checksum)
  })

  it('rejects restore when the stored backup checksum no longer matches the file', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: { products: Array<{ id?: string; product_name?: string }> }
    }
    const product = payload.tables.products.find((row) => row.id === 'SKU-001')
    if (product) product.product_name = '被篡改的备份内容'
    await writeFile(backup.body.row.filePath, JSON.stringify(payload, null, 2))

    await agent
      .post(`/api/backups/${backup.body.row.id}/restore`)
      .send({ confirmation: '确认恢复' })
      .expect(400)

    const preRestoreBackups = await pool.query<{ count: string }>(
      "select count(*)::text as count from backup_files where backup_type = 'pre_restore'",
    )
    expect(preRestoreBackups.rows[0]?.count).toBe('0')
  })

  it('returns 5xx and persists sanitized P1 evidence for restore storage infrastructure failures', async () => {
    const pool = await createTestPool(true)
    let publishedBody = ''
    const readVerifiedFile = vi.fn(async () => publishedBody)
    const backupFileIo = {
      mkdir: vi.fn(async () => undefined),
      writeFile: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ size: Buffer.byteLength(publishedBody) })),
      unlink: vi.fn(async () => undefined),
      writePrivateFileAtomic: vi.fn(async (_filePath: string, contents: string | Uint8Array) => {
        publishedBody = typeof contents === 'string'
          ? contents
          : Buffer.from(contents).toString('utf8')
      }),
      readVerifiedFile,
      deleteVerifiedFile: vi.fn(async () => 'deleted' as const),
    }
    const app = createApp({
      pool,
      useMemorySession: true,
      backupDirectory: '/virtual',
      backupFileIo,
    })
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const storageFailure = Object.assign(
      new Error('permission denied: /private/secret/backup.json'),
      { code: 'EACCES' },
    )
    readVerifiedFile.mockRejectedValueOnce(storageFailure)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const response = await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(500)

      expect(response.body).toEqual({
        message: '备份文件读取失败，请联系管理员检查备份存储',
        code: 'STOKA_RESTORE_VERIFICATION_INFRASTRUCTURE_FAILURE',
        retryable: false,
      })
      expect(await pool.query(
        `select risk_level, reason from alerts
         where alert_type = 'backup_failure' and reason = '备份恢复文件读取或校验基础设施失败'`,
      )).toMatchObject({
        rows: [{ risk_level: 'P1', reason: '备份恢复文件读取或校验基础设施失败' }],
      })
      expect(await pool.query(
        `select action_type, object_id, new_value from operation_logs
         where action_type = 'restore_verification_infrastructure_failed'`,
      )).toMatchObject({
        rows: [expect.objectContaining({
          object_id: backup.body.row.id,
          new_value: expect.objectContaining({ phase: 'artifact_verification', status: 'failed' }),
        })],
      })
      expect(await pool.query(
        'select id from restore_jobs where backup_file_id = $1',
        [backup.body.row.id],
      )).toMatchObject({ rows: [] })
      expect(readVerifiedFile).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(consoleError.mock.calls)).not.toContain('/private/secret')
    } finally {
      consoleError.mockRestore()
    }
  })

  it('rejects a restore whose database path points outside the configured backup directory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const root = await mkdtemp(path.join(os.tmpdir(), 'trada-restore-path-safety-'))
    try {
      const outsidePath = path.join(root, backup.body.row.fileName as string)
      await writeFile(outsidePath, await readFile(backup.body.row.filePath as string))
      await pool.query('update backup_files set file_path = $2 where id = $1', [backup.body.row.id, outsidePath])

      await agent
        .post(`/api/backups/${backup.body.row.id}/restore`)
        .send({ confirmation: '确认恢复' })
        .expect(400)

      await expect(access(outsidePath)).resolves.toBeUndefined()
      const preRestoreBackups = await pool.query<{ count: string }>(
        "select count(*)::text as count from backup_files where backup_type = 'pre_restore'",
      )
      expect(preRestoreBackups.rows[0]?.count).toBe('0')
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it('recovers a stale running restore after process restart instead of permanently blocking writes', async () => {
    const pool = await createTestPool(true)
    createApp({ pool, useMemorySession: true })

    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status)
       values ('BACKUP-RUNNING-GATE', 'running.json', '/tmp/running.json', 0, 'checksum', 'manual', 'completed')`,
    )
    await pool.query(
      `insert into restore_jobs
        (id, backup_file_id, status, message, started_at)
       values ('RESTORE-RUNNING-GATE', 'BACKUP-RUNNING-GATE', 'running', '恢复中', now())`,
    )

    // A new app has no in-memory restore owner. Acquiring the writer lock proves
    // that the persisted running row was left by an interrupted process.
    const restartedApp = createApp({
      pool,
      useMemorySession: true,
      restoreMaintenanceBarrier: {
        async tryEnterWriter() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
        async enterMaintenance() {
          return { provesNoLiveRestore: true, release: async () => undefined }
        },
      },
    })
    await loginAdmin(restartedApp)
    await createBackupFixtureProduct(pool, { id: 'SKU-DURING-RESTORE', productCode: 'SKU-DURING-RESTORE', productName: '恢复期间写入', boxConversionRate: 10 })
    expect((await pool.query("select id from products where id='SKU-DURING-RESTORE'")).rows).toHaveLength(1)
    const recoveredJob = await pool.query(
      `select status, message, completed_at
       from restore_jobs
       where id = 'RESTORE-RUNNING-GATE'`,
    )
    expect(recoveredJob.rows).toEqual([expect.objectContaining({
      status: 'failed',
      message: '恢复进程中断，已自动结束',
      completed_at: expect.any(Date),
    })])
    const recoveryAudit = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'restore_interrupted'
         and object_id = 'BACKUP-RUNNING-GATE'`,
    )
    expect(recoveryAudit.rows).toEqual([expect.objectContaining({
      action_type: 'restore_interrupted',
      object_type: 'backup',
      object_id: 'BACKUP-RUNNING-GATE',
      new_value: {
        restoreJobId: 'RESTORE-RUNNING-GATE',
        status: 'failed',
      },
    })])
  })

  it('reconciles stale running backups without touching fresh backups', async () => {
    const pool = await createTestPool(true)
    const recoveryNow = new Date('2026-07-13T12:00:00.000Z')
    await pool.query(
      `insert into backup_files
        (id, file_name, file_path, file_size_bytes, checksum, backup_type, status, created_at)
       values
        ('BACKUP-STALE-RUNNING', 'stale.json', '/tmp/stale.json', 0, null, 'manual', 'running', $1),
        ('BACKUP-FRESH-RUNNING', 'fresh.json', '/tmp/fresh.json', 0, null, 'automatic', 'running', $2)`,
      [new Date(recoveryNow.getTime() - (61 * 60 * 1000)), new Date(recoveryNow.getTime() - (59 * 60 * 1000))],
    )

    await expect(recoverStaleRunningBackups(pool, { now: recoveryNow })).resolves.toBe(1)
    await expect(recoverStaleRunningBackups(pool, { now: recoveryNow })).resolves.toBe(0)

    const backups = await pool.query(
      `select id, status, message, completed_at
       from backup_files
       where id in ('BACKUP-STALE-RUNNING', 'BACKUP-FRESH-RUNNING')
       order by id`,
    )
    expect(backups.rows).toEqual([
      expect.objectContaining({ id: 'BACKUP-FRESH-RUNNING', status: 'running', message: null, completed_at: null }),
      expect.objectContaining({ id: 'BACKUP-STALE-RUNNING', status: 'failed', message: STALE_RUNNING_BACKUP_FAILURE_MESSAGE, completed_at: expect.any(Date) }),
    ])
    const recoveryAudit = await pool.query(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where action_type = 'backup_interrupted' and object_id = 'BACKUP-STALE-RUNNING'`,
    )
    expect(recoveryAudit.rows).toEqual([expect.objectContaining({
      action_type: 'backup_interrupted',
      object_type: 'backup',
      object_id: 'BACKUP-STALE-RUNNING',
      new_value: { backupType: 'manual', status: 'failed' },
    })])
  })

  it('allows only one concurrent restore start to proceed', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)

    const originalQuery = pool.query.bind(pool)
    const waiters: Array<() => void> = []
    let gateTimer: NodeJS.Timeout | null = null
    const releaseGate = () => {
      if (gateTimer) {
        clearTimeout(gateTimer)
        gateTimer = null
      }
      waiters.splice(0).forEach((resolve) => resolve())
    }
    const waitAtRunningRestoreCheck = () => new Promise<void>((resolve) => {
      waiters.push(resolve)
      if (waiters.length >= 2) {
        releaseGate()
        return
      }
      gateTimer ??= setTimeout(releaseGate, 50)
    })
    pool.query = (async (text: string, values?: unknown[]) => {
      const normalized = text.replace(/\s+/g, ' ').trim()
      if (normalized === "select 1 from restore_jobs where status = 'running' limit 1") {
        await waitAtRunningRestoreCheck()
      }
      return originalQuery(text, values)
    }) as typeof pool.query

    try {
      const responses = await Promise.all([
        agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }),
        agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }),
      ])
      expect(responses.map((response) => response.status).sort()).toEqual([200, 503])
      expect(responses.find((response) => response.status === 503)?.body.message).toBe('系统正在恢复备份，请稍后再试')

      const restoreJobs = await pool.query<{ count: string }>(
        "select count(*)::text as count from restore_jobs where backup_file_id = $1",
        [backup.body.row.id],
      )
      expect(restoreJobs.rows[0]?.count).toBe('1')
    } finally {
      pool.query = originalQuery as typeof pool.query
      releaseGate()
    }
  })

  it('rejects a restore when its Folio identity set differs from the current protected bindings', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const backup = await agent.post('/api/backups').send({}).expect(201)
    await pool.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,status) values('BIND-BACKUP','products','SKU-001','folio-sku-1','{}'::jsonb,'{}'::jsonb,'active')")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '备份中的 Folio 资料身份与当前资料不一致，请先在资料中心核对后再恢复' })
  })

  it('backs up and restores pinned business evidence and refuses older backups that would discard it', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const refs = [{ sourceTable: 'warehouses', sourceRecordId: 'WH-001', revisions: [{ recordId: 'QA-LOCATION', kind: 'locations', version: 1 }] }]
    await pool.query('insert into folio_business_snapshots(id,source_table,source_record_id,"references",fields,captured_by) values($1,$2,$3,$4::jsonb,$5::jsonb,$6)', ['QA-PIN-BACKUP', 'inventory_snapshots', 'QA-INVENTORY', JSON.stringify(refs), JSON.stringify({ warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' }), 'USER-ADMIN'])
    const backup = await agent.post('/api/backups').send({}).expect(201)
    const payload = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as { tables: Record<string, unknown[]> }
    expect(payload.tables.folio_business_snapshots).toEqual([expect.objectContaining({ references: refs, fields: { warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' } })])
    await pool.query('update folio_business_snapshots set fields=$1::jsonb where id=$2', [JSON.stringify({ warehouseName: 'QA 后来选用' }), 'QA-PIN-BACKUP'])
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query('select "references",fields from folio_business_snapshots where id=$1', ['QA-PIN-BACKUP'])).rows[0]).toEqual({ references: refs, fields: { warehouseId: 'WH-001', warehouseName: 'QA 当时仓库' } })
    delete payload.tables.folio_business_snapshots
    const legacy = await agent.post('/api/backups/import').attach('file', Buffer.from(JSON.stringify(payload)), 'before-business-versions.json').expect(201)
    await agent.post(`/api/backups/${legacy.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '此备份没有业务资料版本记录，不能覆盖已有历史引用' })
    expect((await pool.query('select fields from folio_business_snapshots where id=$1', ['QA-PIN-BACKUP'])).rows[0].fields).toMatchObject({ warehouseName: 'QA 当时仓库' })
  })

  it('rejects an orphaned Folio availability source and never re-enables an archived source from a backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query("insert into folio_source_availability(source_table,source_id,availability) values('products','SKU-001','available')")
    const backup = await agent.post('/api/backups').send({}).expect(201)
    await pool.query("update folio_source_availability set availability='archived' where source_table='products' and source_id='SKU-001'")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)
    expect((await pool.query("select availability from folio_source_availability where source_table='products' and source_id='SKU-001'")).rows[0]).toMatchObject({ availability: 'archived' })
    await pool.query("insert into folio_source_availability(source_table,source_id,availability) values('products','missing-source','archived')")
    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(409, { message: '备份缺少当前 Folio 受管来源资料，请先在资料中心核对后再恢复' })
  })
})
