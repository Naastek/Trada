// @vitest-environment node
import request from 'supertest'
import { describe, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('Stoka role permissions', () => {
  it('allows inventory writes only for admins, inventory updaters and sales assistants', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

    await pool.query("update users set role = 'upstream_china' where username = 'jessie'")
    await jessie.get('/api/inventories/template').expect(200)
    await jessie.get('/api/shipments/template').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/inventories/template').expect(200)

    for (const role of ['planner', 'key_account', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/inventories/template').expect(403)
    }
  })

  it('allows shipment writes only for admins, shipment planners and sales assistants', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

    await pool.query("update users set role = 'upstream_singapore' where username = 'jessie'")
    await jessie.get('/api/shipments/template').expect(200)
    await jessie.get('/api/inventories/template').expect(403)

    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await jessie.get('/api/shipments/template').expect(200)

    for (const role of ['planner', 'key_account', 'upstream_china', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.get('/api/shipments/template').expect(403)
    }
  })

  it('lets planners, sales assistants and KA write customer plans without granting upstream accounts access', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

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
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

    await pool.query("update users set role = 'admin' where username = 'jessie'")
    await jessie.patch('/api/parameters/planning_buffer_pct').send({ value: 110 }).expect(200)

    for (const role of ['planner', 'sales_assistant', 'key_account', 'upstream_china', 'upstream_singapore', 'dashboard_viewer']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])
      await jessie.patch('/api/parameters/planning_buffer_pct').send({ value: 110 }).expect(403)
    }
  })

  it('gives KA read access to inventories and shipments without write access', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

    await pool.query("update users set role = 'key_account' where username = 'jessie'")
    await jessie.get('/api/inventories').expect(200)
    await jessie.get('/api/shipments').expect(200)
    await jessie.post('/api/inventories').send({}).expect(403)
    await jessie.post('/api/shipments').send({}).expect(403)
  })

  it('blocks upstream execution accounts from reading non-owned modules and workbench APIs', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', 'hwscjessie123321@#')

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
