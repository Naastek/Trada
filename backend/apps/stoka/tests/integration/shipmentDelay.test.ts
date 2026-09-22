import { newDb } from 'pg-mem'
// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { installCurrentFeishuInventorySource } from '../fixtures/feishuInventorySource'
import { seedDatabase } from '../../server/db/seed'
import { prepareScheduledFeishuInventorySync, confirmScheduledFeishuInventorySync } from '../../server/modules/feishuSheets/feishuInventoryService'
import { withTransaction } from '../../server/modules/calculation/autoCalculation'
import { TEST_ONLY_PASSWORDS, TEST_ONLY_SEED_OPTIONS } from '../fixtures/testCredentials'
import { weeklyShipmentSupplySql } from '../../server/modules/shipment/shipmentScheduleSupply'
import { currentSourceFingerprint } from '../../server/modules/calculation/calculationFreshness'
import { applySchema } from '../../server/db/migrate'

async function setup() {
  const { app, pool } = await createSeededTestApp()
  const { snapshotId } = await installCurrentFeishuInventorySource(pool)
  await pool.query(`insert into shipment_schedule_lines
    (id,snapshot_id,product_id,target_warehouse_id,quantity_ton,schedule_year,schedule_week,available_date,sheet_name,row_number,column_name)
    values ('DELAY-LINE',$1,'SKU-001','WH-001',8,2026,52,'2026-12-27','test',3,'D')`, [snapshotId])
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return { app, pool, agent }
}

describe('weekly arrival delay', () => {
  it('saves an absolute delay, shifts shared supply across years, recalculates, audits, and supports zero reset', async () => {
    const { agent, pool } = await setup()
    const before = await currentSourceFingerprint(pool)
    const response = await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 7, expectedDelayDays: 0 }).expect(200)
    expect(response.body.calculation.calculationRunId).toBeTruthy()
    expect(await currentSourceFingerprint(pool)).not.toBe(before)
    const rows = (await agent.get('/api/shipments').expect(200)).body.rows
    expect(rows[0]).toMatchObject({ delay_days: 7, available_date: '2027-01-03', schedule_year: 2026, schedule_week: 52, quantity_ton: '8.000' })
    const supply = await pool.query(`select * from ${weeklyShipmentSupplySql()} supply`)
    expect(new Date(supply.rows[0].expected_available_date).toISOString().slice(0, 10)).toBe('2027-01-03')
    expect((await pool.query("select new_value from operation_logs where object_type='shipment_schedule_line'")).rows).toEqual([{ new_value: { delayDays: 7 } }])
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 8, expectedDelayDays: 0 }).expect(409)
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 0, expectedDelayDays: 7 }).expect(200)
    expect((await agent.get('/api/shipments')).body.rows[0]).toMatchObject({ delay_days: 0, available_date: '2026-12-27' })
    expect(await currentSourceFingerprint(pool)).toBe(before)
  })

  it('rejects invalid values, unknown fields, stale snapshots and users without write permission', async () => {
    const { agent, pool, app } = await setup()
    for (const delayDays of [-1, 0.5, '1', null, 2147483647]) {
      await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays, expectedDelayDays: 0 }).expect(400)
    }
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 1, expectedDelayDays: 0, quantityTon: 100 }).expect(400)
    await request(app).patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 1, expectedDelayDays: 0 }).expect(401)
    await pool.query("update users set role='key_account' where id='USER-ADMIN'")
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 1, expectedDelayDays: 0 }).expect(403)
    await pool.query("update users set role='admin' where id='USER-ADMIN'")
    await pool.query('update shipment_schedule_snapshots set is_current=false')
    await installCurrentFeishuInventorySource(pool, { snapshotId: 'NEXT-SNAPSHOT' })
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 1, expectedDelayDays: 0 }).expect(409)
  })

  it('keeps original dates, defaults new snapshot lines to zero, and reapplies migrations without overwriting saved delays', async () => {
    const { agent, pool } = await setup()
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 2, expectedDelayDays: 0 }).expect(200)
    await applySchema(pool)
    await seedDatabase(pool, TEST_ONLY_SEED_OPTIONS)
    expect((await pool.query("select delay_days, available_date from shipment_schedule_lines where id='DELAY-LINE'")).rows[0].delay_days).toBe(2)
    await pool.query('update shipment_schedule_snapshots set is_current=false')
    await installCurrentFeishuInventorySource(pool, { snapshotId: 'NEW-SNAPSHOT' })
    await pool.query(`insert into shipment_schedule_lines
      (id,snapshot_id,product_id,target_warehouse_id,quantity_ton,schedule_year,schedule_week,available_date,sheet_name,row_number,column_name)
      values ('NEW-LINE','NEW-SNAPSHOT','SKU-001','WH-001',8,2026,52,'2026-12-27','test',3,'D')`)
    expect((await agent.get('/api/shipments')).body.rows).toEqual([expect.objectContaining({ id: 'NEW-LINE', delay_days: 0, available_date: '2026-12-27' })])
    expect((await pool.query("select delay_days from shipment_schedule_lines where id='DELAY-LINE'")).rows[0].delay_days).toBe(2)
  })
  it('resets delays through the real Feishu confirmation pipeline while retaining old snapshot evidence', async () => {
    const { agent, pool } = await setup()
    await agent.patch('/api/shipments/DELAY-LINE/delay').send({ delayDays: 2, expectedDelayDays: 0 }).expect(200)
    const sourceUrl = 'https://fixture.feishu.cn/sheets/sht_inventory_test'
    await pool.query('update feishu_inventory_settings set source_rules=$1::jsonb', [JSON.stringify({
      totalRowPolicy: 'ignore', sheetProductMappings: { Test: 'SKU-001' }, ignoredSheetNames: [], warehouseMappings: { SHANGHAI: 'WH-001' },
    })])
    const runtime = { nodeEnv: 'test', credentialsRuntime: { mode: 'live' as const, openApiBaseUrl: 'https://open.feishu.cn' },
      readWorkbook: async () => ({ spreadsheetToken: 'sht_inventory_test', title: 'Delay test', sourceUrl, revision: 1,
        sheets: [{ sheetId: 'test', title: 'Test', index: 0, hidden: false, rowCount: 5, columnCount: 4, values: [
          ['Test', '仓库', '库存', '52'], [null, null, null, 52], [null, 'SHANGHAI', 10, 8],
          ['库存日期', '2026-09-01'], ['船期更新日期', '2026-09-02'],
        ] }],
      }),
    }
    const prepared = await prepareScheduledFeishuInventorySync(pool, runtime)
    await withTransaction(pool, (client) => confirmScheduledFeishuInventorySync(client, prepared, 'USER-ADMIN'))
    expect((await agent.get('/api/shipments')).body.rows).toEqual([expect.objectContaining({ delay_days: 0, available_date: '2026-12-27' })])
    const previous = (await pool.query("select delay_days, available_date from shipment_schedule_lines where id='DELAY-LINE'")).rows[0]
    expect(previous.delay_days).toBe(2)
    expect(new Date(previous.available_date).toISOString().slice(0, 10)).toBe('2026-12-27')
  })

  it('upgrades existing rows from migration 56 without changing dates or quantities and safely reruns migration and seed', async () => {
    const database = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
    const { Pool } = database.adapters.createPg()
    const pool = new Pool()
    try {
      await applySchema(pool, { maxMigrationIndex: 56 })
      await seedDatabase(pool, TEST_ONLY_SEED_OPTIONS)
      const { snapshotId } = await installCurrentFeishuInventorySource(pool)
      await pool.query(`insert into shipment_schedule_lines
        (id,snapshot_id,product_id,target_warehouse_id,quantity_ton,schedule_year,schedule_week,available_date,sheet_name,row_number,column_name)
        values ('PRE-MIGRATION',$1,'SKU-001','WH-001',8,2026,52,'2026-12-27','test',3,'D')`, [snapshotId])
      const original = (await pool.query("select * from shipment_schedule_lines where id='PRE-MIGRATION'")).rows[0]
      await applySchema(pool)
      expect((await pool.query("select * from shipment_schedule_lines where id='PRE-MIGRATION'")).rows[0]).toEqual({ ...original, delay_days: 0 })
      await expect(pool.query("update shipment_schedule_lines set delay_days=-1 where id='PRE-MIGRATION'"))
        .rejects.toThrow()
      await pool.query("update shipment_schedule_lines set delay_days=3 where id='PRE-MIGRATION'")
      await applySchema(pool)
      await seedDatabase(pool, TEST_ONLY_SEED_OPTIONS)
      expect((await pool.query("select * from shipment_schedule_lines where id='PRE-MIGRATION'")).rows[0]).toEqual({ ...original, delay_days: 3 })
    } finally { await pool.end() }
  })

})
