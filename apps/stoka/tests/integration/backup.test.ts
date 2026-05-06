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
    'customer_dcs',
    'warehouses',
    'customer_dc_warehouse_routes',
    'parameters',
    'demand_plans',
    'historical_sales',
    'inventories',
    'inventory_snapshots',
    'outbound_logs',
    'shipments',
    'calculation_runs',
    'plan_snapshots',
    'allocations',
    'shortages',
    'alerts',
    'dc_warehouse_quotas',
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

  it('restores legacy demand backups by deriving missing demand range columns', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/demands')
      .send({
        id: 'DEMAND-LEGACY-BACKUP',
        customerId: 'CUST-001',
        dcId: 'TST-DC-001',
        productId: 'SKU-001',
        demandDate: '2026-06-15',
        quantityTon: 10,
      })
      .expect(201)

    const backup = await agent.post('/api/backups').send({}).expect(201)
    const backupBody = JSON.parse(await readFile(backup.body.row.filePath, 'utf8')) as {
      tables: {
        demand_plans: Array<Record<string, unknown>>
        parameters: Array<Record<string, unknown>>
      }
    }
    expect(backupBody.tables.demand_plans.some((row) => row.id === 'DEMAND-LEGACY-BACKUP')).toBe(true)
    for (const row of backupBody.tables.demand_plans) {
      delete row.demand_start_date
      delete row.demand_end_date
    }
    backupBody.tables.parameters = backupBody.tables.parameters.filter((row) => row.key !== 'safety_stock_ratio')
    backupBody.tables.parameters.push(
      { key: 'planning_horizon_days', value_json: 180, label: '计划周期', category: 'calculation' },
      { key: 'safety_stock_days', value_json: 7, label: '安全库存天数', category: 'inventory' },
      { key: 'shipment_delay_alert_days', value_json: 3, label: '未来供应延误预警阈值', category: 'alert' },
      { key: 'safety_stock_ratio', value_json: 0.1, label: '安全库存比例', category: 'inventory' },
    )

    const imported = await agent
      .post('/api/backups/import')
      .attach('file', Buffer.from(JSON.stringify(backupBody)), 'legacy-demand-backup.json')
      .expect(201)

    await agent.delete('/api/demands/DEMAND-LEGACY-BACKUP').expect(200)
    await agent.post(`/api/backups/${imported.body.row.id}/restore`).send({ confirmation: '确认恢复' }).expect(200)

    const restored = await pool.query(
      `select demand_date, demand_start_date, demand_end_date
       from demand_plans
       where id = 'DEMAND-LEGACY-BACKUP'`,
    )
    expect(restored.rowCount).toBe(1)
    const row = restored.rows[0]
    const dateText = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
    expect({
      demandDate: dateText(row.demand_date),
      demandStartDate: dateText(row.demand_start_date),
      demandEndDate: dateText(row.demand_end_date),
    }).toEqual({
      demandDate: '2026-06-15',
      demandStartDate: '2026-06-15',
      demandEndDate: '2026-06-15',
    })

    const parameters = await pool.query(
      `select key, value_json, label
       from parameters
       where key in ('planning_horizon_days', 'safety_stock_days', 'shipment_delay_alert_days', 'safety_stock_ratio')
       order by key`,
    )
    expect(parameters.rows).toEqual([
      { key: 'safety_stock_ratio', value_json: 10, label: '默认安全库存比例' },
    ])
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
      schemaVersion: 1,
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
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      tables: {
        products: [
          {
            'id") values (1); delete from users; --': 'SKU-BAD',
          },
        ],
        customers: [],
        product_customer_bindings: [],
        customer_dcs: [],
        warehouses: [],
        customer_dc_warehouse_routes: [],
        parameters: [],
        demand_plans: [],
        historical_sales: [],
        inventories: [],
        inventory_snapshots: [],
        shipments: [],
        calculation_runs: [],
        allocations: [],
        shortages: [],
        alerts: [],
        dc_warehouse_quotas: [],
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
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      tables: {
        products: [],
        customers: [],
        product_customer_bindings: [],
        customer_dcs: [],
        warehouses: [],
        customer_dc_warehouse_routes: [],
        parameters: [],
        demand_plans: [],
        historical_sales: [],
        inventories: [],
        inventory_snapshots: [],
        shipments: [],
        calculation_runs: [],
        allocations: [],
        shortages: [],
        alerts: [],
        dc_warehouse_quotas: [],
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
