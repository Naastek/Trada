// @vitest-environment node
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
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
      tables: {
        products: [],
        customers: [],
        product_customer_bindings: [],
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
      .attach('file', Buffer.from(JSON.stringify(payload)), 'valid.json')
      .expect(201)
    const fileBody = await readFile(response.body.row.filePath, 'utf8')
    const checksum = crypto.createHash('sha256').update(fileBody).digest('hex')

    expect(response.body.row.checksum).toBe(checksum)
  })
})
