// @vitest-environment node
import { TEST_ONLY_PASSWORDS, TEST_ONLY_SEED_OPTIONS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { seedDatabase } from '../../server/db/seed'
import { createSeededTestApp } from '../fixtures/testApp'
import { createCurrentFeishuPlanFixture, installCurrentFeishuTestSource } from '../fixtures/feishuSource'
import { installCurrentFeishuInventorySource } from '../fixtures/feishuInventorySource'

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
      defaultAllCustomers: false,
      customerScope: { restricted: true, customerIds: ['CUST-001'] },
      defaultManagedCustomerIds: [],
    })
  })

  it('lets users explicitly default to all authorized customers and switch back to one customer', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const legacyDefault = await planner.get('/api/me').expect(200)
    expect(legacyDefault.body.user).toMatchObject({
      defaultCustomerId: null,
      defaultAllCustomers: false,
    })

    const allCustomers = await planner
      .put('/api/user-preferences/default-customer')
      .send({ customerId: null })
      .expect(200)
    expect(allCustomers.body).toMatchObject({
      userId: 'USER-JESSIE',
      defaultCustomerId: null,
      defaultAllCustomers: true,
    })

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      id: 'USER-JESSIE',
      defaultCustomerId: null,
      defaultAllCustomers: true,
    })

    const oneCustomer = await planner
      .put('/api/user-preferences/default-customer')
      .send({ customerId: 'CUST-001' })
      .expect(200)
    expect(oneCustomer.body).toMatchObject({
      defaultCustomerId: 'CUST-001',
      defaultAllCustomers: false,
    })
  })

  it('rejects missing or malformed default customer input', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await planner.put('/api/user-preferences/default-customer').send({}).expect(400)
    await planner.put('/api/user-preferences/default-customer').send({ customerId: '' }).expect(400)
    await planner.put('/api/user-preferences/default-customer').send({ customerId: 123 }).expect(400)
    await planner.put('/api/user-preferences/default-customer').send({ customerId: {} }).expect(400)
  })

  it('keeps an all-customers default inside the current user customer scope', async () => {
    const { app } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)

    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await planner
      .put('/api/user-preferences/default-customer')
      .send({ customerId: null })
      .expect(200)

    const customers = await planner.get('/api/customers').expect(200)
    expect(customers.body.rows.map((row: { id: string }) => row.id)).toEqual(['CUST-001'])
    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      defaultAllCustomers: true,
      customerScope: { restricted: true, customerIds: ['CUST-001'] },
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
      defaultManagedCustomerIds: ['CUST-002', 'CUST-001'],
      defaultManagedCustomers: [
        { customerId: 'CUST-002', customerName: '正新鸡排' },
        { customerId: 'CUST-001', customerName: '塔斯汀' },
      ],
    })

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      id: 'USER-JESSIE',
      defaultManagedCustomerIds: ['CUST-002', 'CUST-001'],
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

  it('keeps each user customer workspace independent and exposes an ordered minimal directory', async () => {
    const { app, pool } = await createSeededTestApp()
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    const johnson = await login(app, 'johnson', TEST_ONLY_PASSWORDS.compatibleUser)

    await jessie
      .put('/api/user-preferences/customer-workspace')
      .send({
        responsibleCustomerIds: ['CUST-002', 'CUST-001'],
        defaultCustomerIds: ['CUST-001', 'CUST-002'],
        defaultAllCustomers: false,
      })
      .expect(200)
    await johnson
      .put('/api/user-preferences/customer-workspace')
      .send({
        responsibleCustomerIds: ['CUST-001'],
        defaultCustomerIds: [],
        defaultAllCustomers: true,
      })
      .expect(200)

    await seedDatabase(pool, TEST_ONLY_SEED_OPTIONS)

    const jessieMe = await jessie.get('/api/me').expect(200)
    expect(jessieMe.body.user).toMatchObject({
      responsibleCustomerIds: ['CUST-002', 'CUST-001'],
      defaultCustomerIds: ['CUST-001', 'CUST-002'],
      defaultCustomerId: 'CUST-001',
      defaultAllCustomers: false,
      defaultManagedCustomerIds: ['CUST-001', 'CUST-002'],
    })
    const johnsonMe = await johnson.get('/api/me').expect(200)
    expect(johnsonMe.body.user).toMatchObject({
      responsibleCustomerIds: ['CUST-001'],
      defaultCustomerIds: [],
      defaultCustomerId: null,
      defaultAllCustomers: true,
    })

    for (const actor of [jessie, johnson]) {
      const directory = await actor.get('/api/user-preferences/customer-directory').expect(200)
      const jessieRow = directory.body.rows.find((row: { userId: string }) => row.userId === 'USER-JESSIE')
      const johnsonRow = directory.body.rows.find((row: { userId: string }) => row.userId === 'USER-JOHNSON')
      expect(jessieRow).toEqual({
        userId: 'USER-JESSIE',
        displayName: '金洁华',
        status: 'active',
        isCurrentUser: actor === jessie,
        responsibleCustomers: [
          { customerId: 'CUST-002', customerName: '正新鸡排' },
          { customerId: 'CUST-001', customerName: '塔斯汀' },
        ],
        defaultCustomers: [
          { customerId: 'CUST-001', customerName: '塔斯汀' },
          { customerId: 'CUST-002', customerName: '正新鸡排' },
        ],
        defaultAllCustomers: false,
        updatedAt: expect.any(String),
      })
      expect(johnsonRow).toEqual({
        userId: 'USER-JOHNSON',
        displayName: 'Johnson',
        status: 'active',
        isCurrentUser: actor === johnson,
        responsibleCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
        defaultCustomers: [],
        defaultAllCustomers: true,
        updatedAt: expect.any(String),
      })
    }

    await request(app).get('/api/user-preferences/customer-directory').expect(401)
  })

  it('keeps legacy defaults distinguishable while presenting their explicit display order', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query(
      `insert into user_preferences (user_id, default_customer_id, default_all_customers)
       values ('USER-JESSIE', 'CUST-002', false)`,
    )
    await pool.query(
      `insert into user_default_managed_customers (id, user_id, customer_id)
       values ('UDMC-LEGACY-1', 'USER-JESSIE', 'CUST-001')`,
    )
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    const me = await planner.get('/api/me').expect(200)
    expect(me.body.user).toMatchObject({
      defaultCustomerId: 'CUST-002',
      defaultCustomerIds: null,
      defaultManagedCustomerIds: ['CUST-001'],
    })
    const directory = await planner.get('/api/user-preferences/customer-directory').expect(200)
    expect(directory.body.rows.find((row: { userId: string }) => row.userId === 'USER-JESSIE')).toMatchObject({
      defaultCustomers: [
        { customerId: 'CUST-002', customerName: '正新鸡排' },
        { customerId: 'CUST-001', customerName: '塔斯汀' },
      ],
      defaultAllCustomers: false,
    })
  })

  it('rejects malformed, duplicate and cross-user customer workspace writes', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    const malformedBodies = [
      {},
      { responsibleCustomerIds: 'CUST-001', defaultCustomerIds: ['CUST-001'], defaultAllCustomers: false },
      { responsibleCustomerIds: [], defaultCustomerIds: [123], defaultAllCustomers: false },
      { responsibleCustomerIds: [], defaultCustomerIds: ['CUST-001', 'CUST-001'], defaultAllCustomers: false },
      { responsibleCustomerIds: [], defaultCustomerIds: [], defaultAllCustomers: false },
      { responsibleCustomerIds: [], defaultCustomerIds: ['CUST-001'], defaultAllCustomers: true },
      {
        userId: 'USER-JOHNSON',
        responsibleCustomerIds: [],
        defaultCustomerIds: ['CUST-001'],
        defaultAllCustomers: false,
      },
    ]
    for (const body of malformedBodies) {
      await planner.put('/api/user-preferences/customer-workspace').send(body).expect(400)
    }

    const johnson = await login(app, 'johnson', TEST_ONLY_PASSWORDS.compatibleUser)
    const johnsonMe = await johnson.get('/api/me').expect(200)
    expect(johnsonMe.body.user).toMatchObject({
      responsibleCustomerIds: [],
      defaultCustomerIds: null,
    })
  })

  it('does not let customer workspace metadata expand the actor customer scope', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await planner
      .put('/api/user-preferences/customer-workspace')
      .send({
        responsibleCustomerIds: ['CUST-002'],
        defaultCustomerIds: ['CUST-001'],
        defaultAllCustomers: false,
      })
      .expect(403)

    const scope = await pool.query(
      `select customer_id
       from user_customer_scopes
       where user_id = 'USER-JESSIE'
       order by customer_id`,
    )
    expect(scope.rows).toEqual([{ customer_id: 'CUST-001' }])
    expect((await pool.query(
      "select 1 from user_responsible_customers where user_id = 'USER-JESSIE'",
    )).rowCount).toBe(0)
  })

  it('prunes ordered preferences when the managed customer scope is reduced', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await planner
      .put('/api/user-preferences/customer-workspace')
      .send({
        responsibleCustomerIds: ['CUST-002', 'CUST-001'],
        defaultCustomerIds: ['CUST-002', 'CUST-001'],
        defaultAllCustomers: false,
      })
      .expect(200)
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)

    expect((await planner.get('/api/me').expect(200)).body.user).toMatchObject({
      customerScope: { restricted: true, customerIds: ['CUST-001'] },
      responsibleCustomerIds: ['CUST-001'],
      defaultCustomerIds: ['CUST-001'],
      defaultCustomerId: 'CUST-001',
      defaultAllCustomers: false,
    })

    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-002'] })
      .expect(200)
    expect((await planner.get('/api/me').expect(200)).body.user).toMatchObject({
      responsibleCustomerIds: [],
      defaultCustomerIds: [],
      defaultCustomerId: null,
      defaultAllCustomers: true,
    })
  })

  it('keeps compatibility setters synchronized after a unified workspace save', async () => {
    const { app } = await createSeededTestApp()
    const planner = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)
    await planner
      .put('/api/user-preferences/customer-workspace')
      .send({
        responsibleCustomerIds: ['CUST-001'],
        defaultCustomerIds: ['CUST-002', 'CUST-001'],
        defaultAllCustomers: false,
      })
      .expect(200)

    await planner
      .put('/api/user-preferences/default-customer')
      .send({ customerId: 'CUST-001' })
      .expect(200)
    expect((await planner.get('/api/me').expect(200)).body.user).toMatchObject({
      responsibleCustomerIds: ['CUST-001'],
      defaultCustomerIds: ['CUST-001'],
      defaultManagedCustomerIds: ['CUST-001'],
      defaultCustomerId: 'CUST-001',
      defaultAllCustomers: false,
    })

    await planner
      .put('/api/user-preferences/default-managed-customers')
      .send({ customerIds: ['CUST-002', 'CUST-001'] })
      .expect(200)
    expect((await planner.get('/api/me').expect(200)).body.user).toMatchObject({
      defaultCustomerIds: ['CUST-002', 'CUST-001'],
      defaultCustomerId: 'CUST-002',
      defaultAllCustomers: false,
    })

    await planner
      .put('/api/user-preferences/default-managed-customers')
      .send({ customerIds: [] })
      .expect(200)
    expect((await planner.get('/api/me').expect(200)).body.user).toMatchObject({
      defaultCustomerIds: [],
      defaultCustomerId: null,
      defaultAllCustomers: true,
    })
  })

  it('filters scoped user customer data and rejects out-of-scope writes', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    // Permission checks below require real shortage rows: explicitly confirm
    // zero stock and no arrivals instead of treating missing inputs as zero.
    await pool.query(`insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, balance_date)
      values ('INV-SCOPE-001', 'WH-001', 'SKU-001', 0, 0, '2026-05-31'),
             ('INV-SCOPE-002', 'WH-001', 'SKU-002', 0, 0, '2026-05-31')`)
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('SCOPE-EMPTY-SCHEDULE', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Scope empty schedule', '{}'::jsonb, 'fixture-scope-empty', true, 'USER-ADMIN')`)
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'SCOPE-EMPTY-SCHEDULE',
      snapshotDate: '2026-05-31',
      inventoryIds: ['INV-SCOPE-001', 'INV-SCOPE-002'],
    })

    await admin
      .put('/api/user-preferences/customer-scope')
      .send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] })
      .expect(200)

    const source = await installCurrentFeishuTestSource(pool)
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-SCOPE-CUST-001',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalBoxQty: 1000,
        splits: [{ warehouseId: 'WH-001', splitBoxQty: 1000 }],
      }, 'rec-scope-cust-001')
    await createCurrentFeishuPlanFixture(pool, 'USER-ADMIN', source, {
        id: 'PLAN-SCOPE-CUST-002',
        customerId: 'CUST-002',
        productId: 'SKU-002',
        planStartDate: '2026-06-20',
        planEndDate: '2026-06-20',
        totalBoxQty: 1000,
        splits: [{ warehouseId: 'WH-001', splitBoxQty: 1000 }],
      }, 'rec-scope-cust-002')
    await admin.post('/api/calculation/run').send({ today: '2026-06-01' }).expect(200)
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

    await planner.get('/api/customer-plan-split-templates').expect(410)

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
      .expect(410)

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

    const requestedMatrixSubset = await admin
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-30&grain=week&customerIds=CUST-001')
      .expect(200)
    expect(requestedMatrixSubset.body.rows.some((row: { productId: string }) => row.productId === 'SKU-001')).toBe(true)
    expect(requestedMatrixSubset.body.rows.every((row: { productId: string }) => row.productId !== 'SKU-002')).toBe(true)
    await planner
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-30&grain=week&customerIds=CUST-001,CUST-002')
      .expect(403)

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

    const requestedWorklistSubset = await admin
      .get('/api/shortage-worklist?customerIds=CUST-001')
      .expect(200)
    expect(requestedWorklistSubset.body.rows.length).toBeGreaterThan(0)
    expect(requestedWorklistSubset.body.rows.every((row: { customerId: string }) => row.customerId === 'CUST-001')).toBe(true)
    await planner.get('/api/shortage-worklist?customerIds=CUST-001').expect(200)
    await planner.get('/api/shortage-worklist?customerIds=CUST-001,CUST-002').expect(403)
    await admin.get('/api/shortage-worklist?customerIds=').expect(400)

    const shortage = await admin.get('/api/shortages').expect(200)
    const outOfScopeShortage = shortage.body.rows.find((row: { customer_id: string }) => row.customer_id === 'CUST-002')
    expect(outOfScopeShortage).toBeTruthy()
    await planner.patch(`/api/shortage-worklist/${outOfScopeShortage.id}`).send({ status: 'in_progress' }).expect(403)
  })
})
