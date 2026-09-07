// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createCustomerOrder } from '../../server/modules/actualPickup/actualPickupService'
import { createSeededTestApp } from '../fixtures/testApp'
import { insertCurrentWeeklyShipmentFixture } from '../fixtures/weeklyShipments'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function splitTemplateWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow(['模板名称', '仓库名称', '分摊比例%'])
  sheet.addRow(['华东优先模板', '上海仓', 60])
  sheet.addRow(['华东优先模板', '广州黄埔/深圳蛇口仓', 40])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

describe('customer plan and customer order flow', () => {
  it('uses exact 12kg box weight for plans, JSON orders, and explicit box-count consistency', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-12KG-EXACT', 'SKU-12KG-EXACT', '十二公斤产品', '精确箱重系列', '12kg/箱', 12.000, 83.333)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-12KG-EXACT', 'SKU-12KG-EXACT', 'CUST-001')`,
    )

    const plan = await agent.post('/api/customer-plans').send({
      id: 'PLAN-12KG-EXACT', customerId: 'CUST-001', productId: 'SKU-12KG-EXACT',
      planStartDate: '2026-06-20', planEndDate: '2026-06-20', totalQtyTon: '0.012', planningBufferPct: '100.00',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '0.012' }],
    }).expect(201)
    expect(plan.body.row).toMatchObject({ totalQtyTon: '0.012', totalBoxQty: 1 })
    expect(plan.body.row.splits[0]).toMatchObject({ splitQtyTon: '0.012', splitBoxQty: 1 })

    const order = await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-12KG-EXACT', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-12KG-EXACT',
      outboundDate: '2026-06-20', qtyTon: '0.012',
    })
    expect(order).toMatchObject({ qtyTon: '0.012', boxQty: 1 })

    const explicit = await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-12KG-BOX', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-12KG-EXACT',
      outboundDate: '2026-06-21', boxQty: 1,
    })
    expect(explicit).toMatchObject({ qtyTon: '0.012', boxQty: 1 })

    await expect(createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-12KG-MISMATCH', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-12KG-EXACT',
      outboundDate: '2026-06-22', qtyTon: '0.024', boxQty: 1,
    })).rejects.toMatchObject({ status: 400, message: '订单吨数与箱数不一致' })
  })

  it('uses box-authoritative aggregate rounding for non-integer kg plans and ton-only orders', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-16-5KG-PLAN', 'SKU-16-5KG-PLAN', '十六点五公斤计划产品', '精确箱重系列', '16.5kg/箱', 16.500, 60.606)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-16-5KG-PLAN', 'SKU-16-5KG-PLAN', 'CUST-001')`,
    )

    const plan = await agent.post('/api/customer-plans').send({
      id: 'PLAN-16-5KG-ROUNDING', customerId: 'CUST-001', productId: 'SKU-16-5KG-PLAN',
      planStartDate: '2026-06-20', planEndDate: '2026-06-20', totalQtyTon: '0.033', totalBoxQty: 2,
      planningBufferPct: '100.00',
      splits: [
        { warehouseId: 'WH-001', splitQtyTon: '0.017', splitBoxQty: 1 },
        { warehouseId: 'WH-003', splitQtyTon: '0.016', splitBoxQty: 1 },
      ],
    }).expect(201)
    expect(plan.body.row).toMatchObject({ totalQtyTon: '0.033', totalBoxQty: 2, totalBufferedQtyTon: '0.033' })
    expect(plan.body.row.splits).toEqual(expect.arrayContaining([
      expect.objectContaining({ warehouseId: 'WH-001', splitQtyTon: '0.017', splitBoxQty: 1 }),
      expect.objectContaining({ warehouseId: 'WH-003', splitQtyTon: '0.016', splitBoxQty: 1 }),
    ]))
    expect(plan.body.row.splits.reduce((sum: number, split: { splitBoxQty: number }) => sum + split.splitBoxQty, 0)).toBe(2)
    expect(plan.body.row.splits.reduce((sum: number, split: { splitQtyTon: string }) => sum + Number(split.splitQtyTon), 0)).toBe(0.033)

    const order = await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-16-5KG-TON-ONLY', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-16-5KG-PLAN',
      outboundDate: '2026-06-21', qtyTon: '0.017',
    })
    expect(order).toMatchObject({ qtyTon: '0.017', boxQty: 1 })

    await agent.post('/api/customer-plans').send({
      id: 'PLAN-16-5KG-BOX-MISMATCH', customerId: 'CUST-001', productId: 'SKU-16-5KG-PLAN',
      planStartDate: '2026-06-20', planEndDate: '2026-06-20', totalQtyTon: '0.033', totalBoxQty: 2,
      planningBufferPct: '100.00',
      splits: [
        { warehouseId: 'WH-001', splitBoxQty: 1 },
        { warehouseId: 'WH-003', splitBoxQty: 2 },
      ],
    }).expect(400, { message: '计划总箱数必须等于大仓拆分箱数合计' })
  })

  it('rejects non-exact planning-buffer percentages without inserting plans or logs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    for (const [suffix, planningBufferPct] of [
      ['BELOW_MIN', '99.99'], ['ZERO', '0'], ['PRECISION', '120.001'], ['RANGE', '10000'], ['SCIENTIFIC', '1e2'],
    ]) {
      await agent.post('/api/customer-plans').send({
        id: `PLAN-BUFFER-${suffix}`, customerId: 'CUST-001', productId: 'SKU-001',
        planStartDate: '2026-06-20', planEndDate: '2026-06-20', totalQtyTon: '16.000', planningBufferPct,
        splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
      }).expect(400)
    }
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from customer_plans where id like 'PLAN-BUFFER-%'",
    )).rows[0]?.count).toBe(0)
    expect((await pool.query<{ count: number }>(
      "select count(*)::int as count from operation_logs where object_id like 'PLAN-BUFFER-%'",
    )).rows[0]?.count).toBe(0)
  })

  it('rejects a JSON singleton-array plan date instead of coercing it to text', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/customer-plans').send({
      id: 'PLAN-ARRAY-DATE', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: ['2026-06-20'], planEndDate: '2026-06-20', totalQtyTon: '16.000',
      planningBufferPct: '100.00',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
    }).expect(400, { message: '计划开始日期必须是有效的 YYYY-MM-DD 日期' })

    expect((await pool.query("select 1 from customer_plans where id = 'PLAN-ARRAY-DATE'")).rowCount).toBe(0)
  })

  it('rejects a JSON singleton-array plan quantity instead of coercing it to a decimal', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/customer-plans').send({
      id: 'PLAN-ARRAY-QUANTITY', customerId: 'CUST-001', productId: 'SKU-001',
      planStartDate: '2026-06-20', planEndDate: '2026-06-20', totalQtyTon: ['16.000'],
      planningBufferPct: '100.00',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
    }).expect(400, { message: '计划总量数字格式不正确' })

    expect((await pool.query("select 1 from customer_plans where id = 'PLAN-ARRAY-QUANTITY'")).rowCount).toBe(0)
  })

  it('rejects customer-plan quantities outside exact numeric(12,3) input boundaries', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = {
      customerId: 'CUST-001', productId: 'SKU-001', planStartDate: '2026-06-20',
      planEndDate: '2026-06-20', planningBufferPct: 100,
    }

    await agent.post('/api/customer-plans').send({
      ...base, id: 'PLAN-PRECISION-OVERFLOW', totalQtyTon: '16.0001',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.0001' }],
    }).expect(400)
    await agent.post('/api/customer-plans').send({
      ...base, id: 'PLAN-INTEGER-OVERFLOW', totalQtyTon: '1000000000',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '1000000000' }],
    }).expect(400)
    await agent.post('/api/customer-plans').send({
      ...base, id: 'PLAN-BOX-OVERFLOW', totalQtyTon: '34359738.368',
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '34359738.368' }],
    }).expect(400, { message: '计划总箱数不能超过 2147483647' })
    await agent.post('/api/customer-plans').send({
      ...base, id: 'PLAN-BUFFERED-BOX-OVERFLOW', totalQtyTon: '34359738.352', planningBufferPct: 120,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: '34359738.352' }],
    }).expect(400, { message: '旧预留库存比例已停用，请使用右上角计划放大；保存计划仅接受 100%' })
  })

  it('rejects customer plan splits that do not sum to the total quantity or whole boxes', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.000',
        planningBufferPct: '100',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '7.984' },
        ],
      })
      .expect(400)

    await agent
      .post('/api/customer-plans')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.008',
        planningBufferPct: '100',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.008' },
        ],
      })
      .expect(400)
  })

  it('creates a customer plan with original per-warehouse quantities and no persistent reserve', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-TST-SKU-001-JUNE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.000',
        planningBufferPct: '100',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.000' },
        ],
      })
      .expect(201)

    expect(response.body.row.totalBoxQty).toBe(1000)
    expect(response.body.row.totalBufferedQtyTon).toBe('16.000')
    expect(response.body.row.totalBufferExtraQtyTon).toBe('0.000')
    expect(response.body.row.splits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          warehouseId: 'WH-001',
          splitBoxQty: 500,
          bufferedQtyTon: '8.000',
          bufferExtraQtyTon: '0.000',
          mappedWarehouseId: 'WH-001',
        }),
      ]),
    )

    const listed = await agent.get('/api/customer-plans?productId=SKU-001').expect(200)
    expect(listed.body.rows.some((row: { id: string }) => row.id === 'PLAN-TST-SKU-001-JUNE')).toBe(true)
  })

  it('updates an existing customer plan and replaces its warehouse split rows', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-EDITABLE',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-10',
        totalQtyTon: '16.000',
        planningBufferPct: '100',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.000' },
        ],
      })
      .expect(201)

    const updated = await agent
      .patch('/api/customer-plans/PLAN-EDITABLE')
      .send({
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-03',
        planEndDate: '2026-06-12',
        totalQtyTon: '24.000',
        planningBufferPct: '100',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '16.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.000' },
        ],
      })
      .expect(200)

    expect(updated.body.row).toMatchObject({
      id: 'PLAN-EDITABLE',
      planStartDate: '2026-06-03',
      planEndDate: '2026-06-12',
      totalQtyTon: '24.000',
      totalBoxQty: 1500,
      planningBufferPct: '100.00',
      totalBufferedQtyTon: '24.000',
      totalBufferExtraQtyTon: '0.000',
    })
    expect(updated.body.row.splits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          warehouseId: 'WH-001',
          splitQtyTon: '16.000',
          splitBoxQty: 1000,
          bufferedQtyTon: '16.000',
        }),
        expect.objectContaining({
          warehouseId: 'WH-003',
          splitQtyTon: '8.000',
          splitBoxQty: 500,
          bufferedQtyTon: '8.000',
        }),
      ]),
    )

    const splitRows = await pool.query<{ split_qty_ton: string }>(
      'select split_qty_ton from customer_plan_splits where plan_id = $1 order by warehouse_id',
      ['PLAN-EDITABLE'],
    )
    expect(splitRows.rows.map((row) => Number(row.split_qty_ton))).toEqual([16, 8])

    const logs = await pool.query<{ action_type: string; object_type: string }>(
      "select action_type, object_type from operation_logs where object_id = 'PLAN-EDITABLE' order by created_at",
    )
    expect(logs.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action_type: 'update', object_type: 'customer_plan' }),
      ]),
    )
  })

  it('lists customer split templates for warehouse-first allocation', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const templates = await agent.get('/api/customer-plan-split-templates?customerId=CUST-001').expect(200)

    expect(templates.body.rows).toEqual([
      expect.objectContaining({
        customerId: 'CUST-001',
        templateName: '默认模板',
        lines: expect.arrayContaining([
          expect.objectContaining({ warehouseId: 'WH-001', splitRatioPct: '19.05' }),
        ]),
      }),
    ])
  })

  it('imports customer-scoped split templates without customer or season columns', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await splitTemplateWorkbook()

    const preview = await agent
      .post('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')
      .attach('file', workbook, 'split.xlsx')
      .expect(200)

    expect(preview.body.summary).toMatchObject({
      templateRows: 2,
      templateCount: 1,
      errorRows: 0,
    })

    await agent
      .post('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')
      .attach('file', workbook, 'split.xlsx')
      .expect(200)

    const templates = await agent.get('/api/customer-plan-split-templates?customerId=CUST-001').expect(200)
    expect(templates.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          customerId: 'CUST-001',
          templateName: '华东优先模板',
          seasonLabel: null,
          lines: expect.arrayContaining([
            expect.objectContaining({ warehouseId: 'WH-001', splitRatioPct: '60.00' }),
            expect.objectContaining({ warehouseId: 'WH-003', splitRatioPct: '40.00' }),
          ]),
        }),
      ]),
    )
  })

  it('saves customer orders as forecast data without changing current inventory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-SAFETY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '8.000',
        availableQtyTon: '8.000',
        safetyStockQtyTon: '4.000',
      })
      .expect(201)

    const order = await createCustomerOrder(pool, 'USER-ADMIN', {
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-06-10',
      qtyTon: '16.000',
    })

    expect(order.qtyTon).toBe('16.000')

    const inventory = await pool.query<{ on_hand_qty_ton: string }>(
      `select on_hand_qty_ton from inventories where id = 'INV-PICKUP-SAFETY'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(8)
  })

  it('updates customer orders but requires Feishu for deletion', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-EDITABLE',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-06-10',
      qtyTon: '8.000',
    })

    const updated = await agent
      .patch('/api/customer-orders/ORDER-EDITABLE')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-12',
        qtyTon: '16.000',
      })
      .expect(200)

    expect(updated.body.row).toMatchObject({
      id: 'ORDER-EDITABLE',
      outboundDate: '2026-06-12',
      qtyTon: '16.000',
    })

    const stalePackaging = await agent
      .patch('/api/customer-orders/ORDER-EDITABLE')
      .send({ expectedPackageUnit: '桶', expectedPackageWeightKg: '16.000' })
      .expect(400)
    expect(stalePackaging.body.message).toContain('产品包装规格已变更')

    await agent.delete('/api/customer-orders/ORDER-EDITABLE').expect(410)
    const listed = await agent.get('/api/customer-orders').expect(200)
    expect(listed.body.rows.some((row: { id: string }) => row.id === 'ORDER-EDITABLE')).toBe(true)
    const retained = await pool.query<{ status: string }>(
      "select status from actual_pickups where id = 'ORDER-EDITABLE'",
    )
    expect(retained.rows).toEqual([{ status: 'posted' }])
  })

  it('rejects manual bulk deletion and preserves every selected customer order', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const id of ['ORDER-BULK-1', 'ORDER-BULK-2', 'ORDER-BULK-KEEP']) {
      await createCustomerOrder(pool, 'USER-ADMIN', {
        id,
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: id === 'ORDER-BULK-1' ? '2026-06-10' : id === 'ORDER-BULK-2' ? '2026-06-11' : '2026-06-12',
        qtyTon: '8.000',
      })
    }

    const deleted = await agent
      .post('/api/customer-orders/bulk-delete')
      .send({ ids: ['ORDER-BULK-1', 'ORDER-BULK-2'] })
      .expect(410)

    expect(deleted.body.message).toContain('飞书')
    const listed = await agent.get('/api/customer-orders').expect(200)
    const ids = listed.body.rows.map((row: { id: string }) => row.id)
    expect(ids).toContain('ORDER-BULK-1')
    expect(ids).toContain('ORDER-BULK-2')
    expect(ids).toContain('ORDER-BULK-KEEP')
  })

  it('rejects customer orders whose derived box quantity exceeds PostgreSQL int32', async () => {
    const { pool } = await createSeededTestApp()

    await expect(createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-BOX-OVERFLOW',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-06-10',
      qtyTon: '34359738.368',
    })).rejects.toMatchObject({ status: 400, message: '订单箱数不能超过 2147483647' })
  })

  it('marks customer orders before the system date as expired', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createCustomerOrder(pool, 'USER-ADMIN', {
      id: 'ORDER-EXPIRED',
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2000-01-01',
      qtyTon: '8.000',
    })

    const listed = await agent.get('/api/customer-orders').expect(200)
    expect(listed.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ORDER-EXPIRED', isExpired: true }),
      ]),
    )
  })

  it('uses a Sunday weekly arrival in the non-blocking customer order coverage estimate', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SHIP-SNAPSHOT-PICKUP-FEASIBLE', lineId: 'SHIP-LINE-PICKUP-FEASIBLE',
      productId: 'SKU-001', warehouseId: 'WH-001', quantityTon: 16,
      scheduleYear: 2026, scheduleWeek: 23, availableDate: '2026-06-07', snapshotDate: '2026-06-01',
    })

    const feasibility = await agent
      .post('/api/customer-orders/feasibility')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '16.000',
      })
      .expect(200)

    expect(feasibility.body.canSave).toBe(true)
    expect(feasibility.body.availableQtyTon).toBe('16.000')
  })

  it('does not double-count a weekly arrival already included in the inventory balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/inventories').send({
      id: 'INV-PICKUP-WEEKLY-BALANCE', warehouseId: 'WH-001', productId: 'SKU-001',
      onHandQtyTon: '16.000', balanceDate: '2026-06-07',
    }).expect(201)
    await insertCurrentWeeklyShipmentFixture(pool, {
      snapshotId: 'SHIP-SNAPSHOT-PICKUP-BALANCED', lineId: 'SHIP-LINE-PICKUP-BALANCED',
      productId: 'SKU-001', warehouseId: 'WH-001', quantityTon: 16,
      scheduleYear: 2026, scheduleWeek: 23, availableDate: '2026-06-07', snapshotDate: '2026-06-01',
    })

    const feasibility = await agent
      .post('/api/customer-orders/feasibility')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '24.000',
      })
      .expect(200)

    expect(feasibility.body.canSave).toBe(false)
    expect(feasibility.body.availableQtyTon).toBe('16.000')
    expect(feasibility.body.currentStockQtyTon).toBe('16.000')
    expect(feasibility.body.inboundBeforeOutboundQtyTon).toBe('0.000')
    expect(feasibility.body.shortageQtyTon).toBe('8.000')
  })

  it('returns SKU trend points for plan, buffered plan, customer orders and forecast inventory balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    // This scenario has a confirmed empty arrival schedule, not missing data.
    await pool.query(`insert into shipment_schedule_snapshots
      (id, snapshot_date, schedule_year, template_id, template_name, template_rules, file_sha256, is_current, confirmed_by)
      values ('SCHEDULE-TREND-EMPTY', '2026-05-31', 2026, 'INV-IMPORT-TPL-AASTAR',
        'Trend empty schedule', '{}'::jsonb, 'fixture-trend-empty', true, 'USER-ADMIN')`)
    await agent
      .post('/api/inventories')
      .send({ id: 'INV-TREND-OPENING', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '16.000', balanceDate: '2026-05-31' })
      .expect(201)
    await agent
      .post('/api/customer-plans')
      .send({
        id: 'PLAN-TREND',
        customerId: 'CUST-001',
        productId: 'SKU-001',
        planStartDate: '2026-06-01',
        planEndDate: '2026-06-02',
        totalQtyTon: '16.000',
        planningBufferPct: '100',
        splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
      })
      .expect(201)
    await createCustomerOrder(pool, 'USER-ADMIN', {
      customerId: 'CUST-001',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      outboundDate: '2026-06-01',
      qtyTon: '8.000',
    })
    await pool.query('delete from inventory_snapshots where product_id = $1', ['SKU-001'])

    const trend = await agent
      .get('/api/inspection/sku-trend?productId=SKU-001&from=2026-06-01&to=2026-06-02&today=2026-06-01')
      .expect(200)

    // 订单接管 6/1：当日预测出库只剩真实订单；计划尾段 6/2 按原始日速率 8 吨归集
    expect(trend.body.openingInventoryWarning).toContain('D+1')
    expect(trend.body.openingInventoryQtyTon).toBe('16.000')
    expect(trend.body.points).toEqual([
      expect.objectContaining({
        date: '2026-06-01',
        plannedQtyTon: '0.000',
        bufferedPlannedQtyTon: '0.000',
        customerOrderQtyTon: '8.000',
        uncoveredPlannedQtyTon: '0.000',
        projectedDemandQtyTon: '8.000',
        inventoryBalanceQtyTon: '8.000',
      }),
      expect.objectContaining({
        date: '2026-06-02',
        plannedQtyTon: '8.000',
        bufferedPlannedQtyTon: '8.000',
        customerOrderQtyTon: '0.000',
        uncoveredPlannedQtyTon: '8.000',
        projectedDemandQtyTon: '8.000',
        inventoryBalanceQtyTon: '0.000',
      }),
    ])

    const aggregateTrend = await agent
      .get('/api/inspection/sku-trend?from=2026-06-01&to=2026-06-02&today=2026-06-01')
      .expect(200)

    expect(aggregateTrend.body.productId).toBeNull()
    expect(aggregateTrend.body.points[1]).toEqual(expect.objectContaining({
      projectedDemandQtyTon: '8.000',
      inventoryBalanceQtyTon: '0.000',
    }))
  })
})
