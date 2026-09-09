// @vitest-environment node
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createCurrentFeishuInventoryFixture } from '../fixtures/feishuInventorySource'
import { installCurrentFeishuTestSource } from '../fixtures/feishuSource'
import { upsertInventory } from '../../server/modules/inventory/inventoryService'
import { loadCurrentFeishuSourceKeys } from '../../server/modules/feishuBitable/feishuBitableSettings'

const retired = [
  ['get', '/inventories/template'],
  ['post', '/inventories'],
  ['patch', '/inventories/INV-OLD'],
  ['delete', '/inventories/INV-OLD'],
  ['post', '/inventories/bulk-align'],
  ['post', '/inventories/bulk-effective-date'],
  ['post', '/inventories/bulk-delete'],
  ['post', '/inventories/import/inspect'],
  ['post', '/inventories/import/preview'],
  ['post', '/inventories/import/confirm'],
  ['post', '/inventory-transit/import/preview'],
  ['post', '/inventory-transit/import/confirm'],
  ['get', '/inventory-import-templates'],
  ['post', '/inventory-import-templates'],
  ['get', '/shipments/import/templates'],
  ['get', '/shipments/template'],
  ['post', '/shipments/import/preview'],
  ['post', '/shipments/import/confirm'],
  ['post', '/shipments'],
  ['patch', '/shipments/SHIP-OLD'],
  ['delete', '/shipments/SHIP-OLD'],
  ['post', '/shipments/SHIP-OLD/enter-inventory'],
  ['get', '/customer-plan-split-templates'],
  ['get', '/customer-plan-split-templates/template?customerId=CUST-001'],
  ['post', '/customer-plan-split-templates/import/preview?customerId=CUST-001'],
  ['post', '/customer-plan-split-templates/import/confirm?customerId=CUST-001'],
  ['delete', '/customer-plan-split-templates/OLD'],
] as const

async function state(pool: { query: (sql: string) => Promise<{rows: unknown[]}> }) {
  return (await pool.query(`select
    (select count(*)::int from inventories) as inventories,
    (select count(*)::int from inventory_snapshots) as history,
    (select count(*)::int from shipment_schedule_snapshots) as arrivals,
    (select count(*)::int from customer_plan_split_templates) as templates,
    (select count(*)::int from operation_logs) as audits,
    (select count(*)::int from calculation_runs) as calculations`)).rows
}

describe('legacy inventory, arrival and template routes are retired', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('requires authentication and permission before exposing the retirement response', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query("update users set role='dashboard_viewer' where username='johnson'")
    const viewer = request.agent(app)
    await viewer.post('/api/auth/login').send({ username: 'johnson', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    for (const [method, path] of retired) {
      await request(app)[method](`/api${path}`).expect(401)
      await viewer[method](`/api${path}`).expect(403)
    }
  })

  it('returns 410 before workbook parsing and preserves stock, snapshots, templates, audits and calculations', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    const before = await state(pool)
    for (const [method, path] of retired) {
      const call = admin[method](`/api${path}`)
      if (method === 'post' || method === 'patch') {
        call.set('Content-Type', 'multipart/form-data; boundary=Unfinished').send('--Unfinished\r\ninvalid workbook')
      }
      const response = await call.expect(410)
      expect(response.body.message).toMatch(/飞书|退役/)
    }
    expect(await state(pool)).toEqual(before)
  })

  it('lists only the accepted Sheets batch even when old balances remain in storage', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await upsertInventory(pool, 'USER-ADMIN', {
      id: 'INV-LEGACY-DALIAN', warehouseId: 'WH-009', productId: 'SKU-001', onHandQtyTon: 320, balanceDate: '2026-09-01', updateSource: 'demo_10ton_30delivery',
    })
    const legacyCount = (await pool.query('select count(*)::int as count from inventories')).rows[0].count
    expect(legacyCount).toBeGreaterThan(0)
    expect((await admin.get('/api/inventories').expect(200)).body.rows).toEqual([])
    const source = await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
      id: 'INV-SOURCE-ONLY', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 12, balanceDate: '2026-09-01',
    })
    const rows = (await admin.get('/api/inventories').expect(200)).body.rows
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({id: source.id, update_source: 'feishu_sheets'})
    expect(Number(rows[0].on_hand_qty_ton)).toBe(12)
    expect(rows[0].balance_date).toBe('2026-09-01')
    for (const key of ['available_qty_ton', 'allocated_qty_ton', 'frozen_qty_ton', 'safety_stock_qty_ton', 'expiry_date']) {
      expect(rows[0]).not.toHaveProperty(key)
    }
  })

  it('uses one Asia/Shanghai as-of date for the inventory list consumption rate', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await createCurrentFeishuInventoryFixture(pool, 'USER-ADMIN', {
      id: 'INV-SHANGHAI-MIDNIGHT', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 12,
      balanceDate: '2026-06-16',
    })
    await installCurrentFeishuTestSource(pool)
    const sources = await loadCurrentFeishuSourceKeys(pool)
    await pool.query(
      `insert into actual_pickups
        (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, feishu_record_id)
       values ('ORDER-SHANGHAI-MIDNIGHT', 'CUST-001', 'WH-001', 'SKU-001', '2026-06-16', 12, 1200,
         'posted', $1, 'current-record-midnight')`,
      [sources.orders],
    )
    await pool.query("update parameters set value_json = '1'::jsonb where key = 'demand_consumption_lookback_days'")
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-06-15T16:00:00.000Z')

    const rows = (await admin.get('/api/inventories').expect(200)).body.rows

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'INV-SHANGHAI-MIDNIGHT',
      daily_consumption_ton: '12.000',
      runway_days: '1.0',
    })
  })
})
