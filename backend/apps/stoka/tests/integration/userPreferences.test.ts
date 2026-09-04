// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('user customer preferences', () => {
  it('lets admins assign scoped customers and users choose a default customer', async () => {
    const { app } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const scope = await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)
    expect(scope.body).toMatchObject({
      userId: 'USER-JESSIE',
      customerScope: { restricted: true, customerIds: ['CUST-001'] },
    })

    await planner
      .put('/api/user-preferences/default-customer')
      .send({ customerId: 'CUST-001' })
      .expect(200)

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      id: 'USER-JESSIE',
      defaultCustomerId: 'CUST-001',
      customerScope: { restricted: true, customerIds: ['CUST-001'] },
      defaultManagedCustomerIds: [],
    })
  })

  it('does not let planners manage another user customer scope by default', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await planner
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-ADMIN', customerIds: ['CUST-001'] })
      .expect(403)

    const scope = await planner
      .get('/api/user-preferences/customer-scope?userId=USER-ADMIN')
      .expect(200)
    expect(scope.body.userId).toBe('USER-JESSIE')
  })

  it('lets users save a default plan display model', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const saved = await planner
      .put('/api/user-preferences/default-plan-model')
      .send({ planModel: 'daily_linear' })
      .expect(200)
    expect(saved.body).toMatchObject({
      userId: 'USER-JESSIE',
      defaultPlanModel: 'daily_linear',
    })

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      id: 'USER-JESSIE',
      defaultPlanModel: 'daily_linear',
    })

    await planner
      .put('/api/user-preferences/default-plan-model')
      .send({ planModel: 'unsupported_model' })
      .expect(400)
  })

  it('reads legacy monthly preferences as weekly and rejects new monthly preferences', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query(`insert into user_preferences (user_id, default_plan_model)
      values ('USER-JESSIE', 'month_start_full')
      on conflict (user_id) do update set default_plan_model = excluded.default_plan_model`)
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user.defaultPlanModel).toBe('iso_week_linear')
    await planner.put('/api/user-preferences/default-plan-model')
      .send({ planModel: 'month_start_full' }).expect(400)
    await planner.put('/api/user-preferences/default-plan-model')
      .send({ planModel: 'daily_linear' }).expect(200)
    const refreshed = await planner.get('/api/me').expect(200)
    expect(refreshed.body.user.defaultPlanModel).toBe('daily_linear')
  })

  it('lets users save default managed customers for page filters', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const saved = await planner
      .put('/api/user-preferences/default-managed-customers')
      .send({ customerIds: ['CUST-002', 'CUST-001', 'CUST-001'] })
      .expect(200)
    expect(saved.body).toMatchObject({
      userId: 'USER-JESSIE',
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
      defaultManagedCustomers: [
        { customerId: 'CUST-001', customerName: '塔斯汀' },
        { customerId: 'CUST-002', customerName: '正新鸡排' },
      ],
    })

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      id: 'USER-JESSIE',
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
    })

    const cleared = await planner
      .put('/api/user-preferences/default-managed-customers')
      .send({ customerIds: [] })
      .expect(200)
    expect(cleared.body).toMatchObject({
      userId: 'USER-JESSIE',
      defaultManagedCustomerIds: [],
      defaultManagedCustomers: [],
    })
  })

  it('filters scoped user customer data and rejects out-of-scope writes', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)

    await admin
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SCOPE-CUST-001',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)
    await admin
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SCOPE-CUST-002',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(201)
    await pool.query(
      `insert into alerts
        (id, alert_type, risk_level, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status)
       values ('ALERT-SCOPE-GENERIC-SKU-001', 'inventory_runway', 'P2', 'WH-001', 'SKU-001', 8, '2026-06-20', '产品级库存告警', '安排入仓', 'open')`,
    )

    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    const customers = await planner.get('/api/customers').expect(200)
    expect(customers.body.rows.map((row: { id: string }) => row.id)).toEqual(['CUST-001'])

    const plans = await planner.get('/api/customer-plans').expect(200)
    expect(plans.body.rows.map((row: { id: string }) => row.id)).toEqual(['PLAN-SCOPE-CUST-001'])

    const templates = await planner.get('/api/customer-plan-split-templates').expect(200)
    expect(templates.body.rows.map((row: { customerId: string }) => row.customerId)).toEqual(['CUST-001'])

    await planner
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-SCOPE-DENIED',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-21',
        planEndDate: '2026-06-21',
        totalQtyTon: 16,
        planningBufferPct: 100,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: 16 }],
      })
      .expect(403)

    const adminTemplates = await admin.get('/api/customer-plan-split-templates').expect(200)
    const outOfScopeTemplate = adminTemplates.body.rows.find((row: { customerId: string }) => row.customerId === 'CUST-002')
    expect(outOfScopeTemplate).toBeTruthy()
    await planner.delete(`/api/customer-plan-split-templates/${outOfScopeTemplate.id}`).expect(403)

    await planner.patch('/api/product-customer-bindings/PCB-SKU-002-CUST-002').send({}).expect(403)
    await planner.delete('/api/product-customer-bindings/PCB-SKU-002-CUST-002').expect(403)

    const fullMatrix = await planner
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-30&grain=week')
      .expect(200)
    expect(fullMatrix.body.rows.every((row: { productId: string }) => row.productId !== 'SKU-002')).toBe(true)
    const scopedMatrixRow = fullMatrix.body.rows.find(
      (row: { productId: string; warehouseId: string }) => row.productId === 'SKU-001' && row.warehouseId === 'WH-001',
    )
    expect(scopedMatrixRow).toBeTruthy()
    expect(Object.values(scopedMatrixRow.cells).some((cell) => Number((cell as { openAlertCount: number }).openAlertCount) > 0))
      .toBe(true)

    await planner
      .get('/api/inspection/sku-trend?from=2026-06-20&to=2026-06-20&productId=SKU-002')
      .expect(400)
    await planner
      .get('/api/inspection/sku-trend?from=2026-06-20&to=2026-06-20&productId=SKU-002&customerId=CUST-002')
      .expect(403)

    await admin.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
    await pool.query(
      `insert into alerts
        (id, alert_type, risk_level, warehouse_id, product_id, affected_qty_ton, affected_date, reason, suggested_action, status)
       values ('ALERT-SCOPE-GENERIC-SKU-001-AFTER-CALC', 'inventory_runway', 'P2', 'WH-001', 'SKU-001', 8, '2026-06-20', '产品级库存告警', '安排入仓', 'open')`,
    )
    const scopedCoverage = await planner
      .get('/api/coverage/overview?lens=warehouse_product&period=custom&from=2026-06-20&to=2026-06-20')
      .expect(200)
    const scopedCoverageRow = scopedCoverage.body.rows.find((row: { productId: string }) => row.productId === 'SKU-001')
    expect(scopedCoverageRow?.cells.custom.openAlertCount).toBeGreaterThan(0)

    const shortage = await admin.get('/api/shortages').expect(200)
    const outOfScopeShortage = shortage.body.rows.find((row: { customer_id: string }) => row.customer_id === 'CUST-002')
    expect(outOfScopeShortage).toBeTruthy()
    await planner.patch(`/api/shortage-worklist/${outOfScopeShortage.id}`).send({ status: 'in_progress' }).expect(403)
  })
})
