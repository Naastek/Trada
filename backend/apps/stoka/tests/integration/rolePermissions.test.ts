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

describe('Stoka role permissions', () => {
  it('keeps customer-scope management out of the planner default role', () => {
    expect(defaultPermissionKeysForRole('planner')).not.toContain('system.customer_scope.manage')
  })

  it('preserves inventory write permissions on retired import endpoints', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    await jessie.get('/api/inventory-import-templates').expect(410)
    await jessie.get('/api/shipments/import/templates').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/inventory-import-templates').expect(410)

    for (const role of ['planner', 'key_account', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/inventory-import-templates').expect(403)
    }
  })

  it('preserves shipment write permissions on retired import endpoints', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.get('/api/shipments/import/templates').expect(410)
    await jessie.get('/api/inventory-import-templates').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/shipments/import/templates').expect(410)

    for (const role of ['planner', 'key_account', 'upstream_china', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/shipments/import/templates').expect(403)
    }
  })

  it('retires direct shipment stock mutations for every business role', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    const before = await pool.query('select id, on_hand_qty_ton from inventories order by id')
    for (const role of ['admin', 'upstream_singapore', 'upstream_china', 'sales_assistant', 'key_account']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.post('/api/shipments/LEGACY/enter-inventory').send({}).expect(['admin', 'upstream_singapore', 'sales_assistant'].includes(role) ? 410 : 403)
      await jessie.post('/api/shipments/LEGACY/undo-inventory-entry').send({}).expect(['admin', 'upstream_singapore', 'sales_assistant'].includes(role) ? 410 : 403)
    }
    expect((await pool.query('select id, on_hand_qty_ton from inventories order by id')).rows).toEqual(before.rows)
  })

  it('preserves customer plan permissions while retiring template downloads', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    for (const role of ['planner', 'sales_assistant', 'key_account']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/customer-plan-split-templates/template?customerId=CUST-001').expect(410)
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
    await jessie.patch('/api/parameters/alert_runway_warning_days').send({ value: 11 }).expect(200)

    for (const role of ['planner', 'sales_assistant', 'key_account', 'upstream_china', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.patch('/api/parameters/alert_runway_warning_days').send({ value: 11 }).expect(403)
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
