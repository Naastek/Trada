// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { defaultPermissionKeysForRole } from '../../server/modules/auth/permissions'
import { createSeededTestApp } from '../fixtures/testApp'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

function dateText(value: unknown) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

describe('Stoka role permissions', () => {
  it('keeps customer-scope management out of the planner default role', () => {
    expect(defaultPermissionKeysForRole('planner')).not.toContain('system.customer_scope.manage')
  })

  it('allows inventory writes only for admins, inventory updaters and sales assistants', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    await jessie.get('/api/inventory-import-templates').expect(200)
    await jessie.get('/api/shipments/template').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/inventory-import-templates').expect(200)

    for (const role of ['planner', 'key_account', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/inventory-import-templates').expect(403)
    }
  })

  it('allows shipment writes only for admins, shipment planners and sales assistants', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.get('/api/shipments/template').expect(200)
    await jessie.get('/api/inventory-import-templates').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/shipments/template').expect(200)

    for (const role of ['planner', 'key_account', 'upstream_china', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/shipments/template').expect(403)
    }
  })

  it('keeps shipment inventory entry under inventory write roles instead of shipment planner roles', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await admin
      .post('/api/inventories')
      .send({
        id: 'INV-SHIPMENT-PERMISSION',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)
    await admin
      .post('/api/shipments')
      .send({
        id: 'SHIP-INVENTORY-PERMISSION',
        shipmentCode: 'SHIP-INVENTORY-PERMISSION',
        productId: 'SKU-001',
        quantityTon: '5.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
      })
      .expect(201)

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.post('/api/shipments/SHIP-INVENTORY-PERMISSION/enter-inventory').send({}).expect(403)

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    const entered = await jessie
      .post('/api/shipments/SHIP-INVENTORY-PERMISSION/enter-inventory')
      .send({
        eta: '2030-01-01',
        expectedWarehouseDate: '2030-01-05',
        arrivalDelayDays: 99,
        remark: 'should not be editable from inventory action',
      })
      .expect(200)
    expect(entered.body.row).toBeUndefined()
    expect(entered.body.shipment).toMatchObject({
      shipmentId: 'SHIP-INVENTORY-PERMISSION',
      inventoryEntered: true,
      inventoryEnteredBy: 'USER-JESSIE',
      inventoryEntrySnapshotId: expect.any(String),
    })
    expect(entered.body.shipment.inventoryEnteredAt).toEqual(expect.any(String))
    for (const schedulingField of [
      'shipment_code',
      'product_id',
      'quantity_ton',
      'target_warehouse_id',
      'eta',
      'arrival_delay_days',
      'expected_warehouse_date',
      'expected_available_date',
      'remark',
    ]) {
      expect(entered.body.shipment).not.toHaveProperty(schedulingField)
      expect(entered.body).not.toHaveProperty(schedulingField)
    }

    const afterEnter = await pool.query<{
      eta: string
      expected_warehouse_date: string
      arrival_delay_days: number
      remark: string | null
    }>(
      `select eta, expected_warehouse_date, arrival_delay_days, remark
       from shipments
       where id = 'SHIP-INVENTORY-PERMISSION'`,
    )
    expect(dateText(afterEnter.rows[0].eta)).toBe('2026-06-01')
    expect(dateText(afterEnter.rows[0].expected_warehouse_date)).toBe('2026-06-01')
    expect(afterEnter.rows[0].arrival_delay_days).toBe(0)
    expect(afterEnter.rows[0].remark).toBeNull()

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.post('/api/shipments/SHIP-INVENTORY-PERMISSION/undo-inventory-entry').send({}).expect(403)

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    const undone = await jessie.post('/api/shipments/SHIP-INVENTORY-PERMISSION/undo-inventory-entry').send({}).expect(200)
    expect(undone.body.row).toBeUndefined()
    expect(undone.body.shipment).toMatchObject({
      shipmentId: 'SHIP-INVENTORY-PERMISSION',
      inventoryEntered: false,
      inventoryEnteredAt: null,
      inventoryEnteredBy: null,
      inventoryEntrySnapshotId: null,
    })
    expect(undone.body.shipment).not.toHaveProperty('eta')
  })

  it('lets planners, sales assistants and KA write customer plans without granting upstream accounts access', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    for (const role of ['planner', 'sales_assistant', 'key_account']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/customer-plan-split-templates/template?customerId=CUST-001').expect(200)
    }

    for (const role of ['upstream_china', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/customer-plan-split-templates/template?customerId=CUST-001').expect(403)
    }
  })

  it('keeps parameter writes admin-only', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'admin' where username = 'jessie'")
    await jessie.patch('/api/parameters/planning_buffer_pct').send({ value: 110 }).expect(200)

    for (const role of ['planner', 'sales_assistant', 'key_account', 'upstream_china', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.patch('/api/parameters/planning_buffer_pct').send({ value: 110 }).expect(403)
    }
  })

  it('gives KA read access to inventories and shipments without write access', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'key_account' where username = 'jessie'")
    await jessie.get('/api/inventories').expect(200)
    await jessie.get('/api/shipments').expect(200)
    await jessie.post('/api/inventories').send({}).expect(403)
    await jessie.post('/api/shipments').send({}).expect(403)
  })

  it('blocks upstream execution accounts from reading non-owned modules and workbench APIs', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    await jessie.get('/api/products').expect(200)
    await jessie.get('/api/warehouses').expect(200)
    await jessie.get('/api/parameters').expect(200)
    await jessie.get('/api/inventories').expect(200)
    await jessie.get('/api/shipments').expect(403)
    await jessie.get('/api/customers').expect(403)
    await jessie.get('/api/product-customer-bindings').expect(403)
    await jessie.get('/api/customer-plans').expect(403)
    await jessie.get('/api/customer-orders').expect(403)
    await jessie.get('/api/shortage-worklist').expect(403)
    await jessie.get('/api/coverage/drill').expect(403)
    await jessie.get('/api/coverage/overview').expect(403)
    await jessie.get('/api/warehouse-inventory/overview').expect(403)
    await jessie.get('/api/inspection/full-matrix').expect(403)

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.get('/api/products').expect(200)
    await jessie.get('/api/warehouses').expect(200)
    await jessie.get('/api/parameters').expect(200)
    await jessie.get('/api/shipments').expect(200)
    await jessie.get('/api/inventories').expect(403)
    await jessie.get('/api/customers').expect(403)
    await jessie.get('/api/product-customer-bindings').expect(403)
    await jessie.get('/api/customer-plans').expect(403)
    await jessie.get('/api/customer-orders').expect(403)
    await jessie.get('/api/shortage-worklist').expect(200)
    await jessie.get('/api/coverage/drill').expect(400)
    await jessie.get('/api/coverage/overview').expect(403)
    await jessie.get('/api/warehouse-inventory/overview').expect(403)
    await jessie.get('/api/inspection/full-matrix').expect(403)
  })
})
