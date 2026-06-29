// @vitest-environment node
import crypto from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { addDays, today } from '../../server/shared/dates'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('backup api', () => {
  const businessBackupTables = [
    'products',
    'customers',
    'product_customer_bindings',
    'product_customer_substitutions',
    'warehouses',
    'parameters',
    'customer_plan_split_templates',
    'customer_plan_split_template_lines',
    'customer_plans',
    'customer_plan_splits',
    'actual_pickups',
    'business_calendar_days',
    'inventories',
    'inventory_snapshots',
    'shipments',
    'calculation_runs',
    'coverage_period_cells',
    'allocations',
    'shortages',
    'alerts',
    'warehouse_replenishment_requirements',
  ].sort()

  it('creates and restores a business data backup', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    await agent
      .post('/api/products')
      .send({ id: 'SKU-TEMP', productCode: 'SKU-TEMP', productName: '临时产品', boxConversionRate: 10 })
      .expect(201)

    await agent.post(`/api/backups/${backup.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const result = await pool.query("select 1 from products where id = 'SKU-TEMP'")
    expect(result.rowCount).toBe(0)
    const restoredSeedProduct = await pool.query("select 1 from products where id = 'SKU-001'")
    expect(restoredSeedProduct.rowCount).toBe(1)
  })

  it('captures committed rows in a consistent snapshot when exporting a backup', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/products')
      .send({ id: 'SKU-SNAP', productCode: 'SKU-SNAP', productName: '快照产品', boxConversionRate: 10 })
      .expect(201)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupBody = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, Array<{ id?: string }>>
    }

    // The snapshot transaction must read committed data for every whitelisted
    // table, not an empty or stale view.
    expect(backupBody.tables.products.some((row) => row.id === 'SKU-SNAP')).toBe(true)
    expect(backupBody.tables.products.some((row) => row.id === 'SKU-001')).toBe(true)
    expect(backupBody.tables.warehouses.length).toBeGreaterThan(0)
  })

  it('exports only Stoka business whitelist tables and excludes auth, audit, and backup state', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupBody = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: Record<string, unknown[]>
    }

    expect(Object.keys(backupBody.tables).sort()).toEqual(businessBackupTables)
    expect(Object.keys(backupBody.tables)).not.toEqual(
      expect.arrayContaining(['users', 'operation_logs', 'backup_files', 'restore_jobs']),
    )
  })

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

    await agent
      .post('/api/customer-plans')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate,
        planEndDate,
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)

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

  it('blocks ordinary mutating routes while a restore job is running', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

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

    const response = await agent
      .post('/api/products')
      .send({ id: 'SKU-DURING-RESTORE', productCode: 'SKU-DURING-RESTORE', productName: '恢复期间写入', boxConversionRate: 10 })
      .expect(503)

    expect(response.body.message).toBe('系统正在恢复备份，请稍后再试')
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
})
