// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

async function splitTemplateWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow(['模板名称', '仓库名称', '分摊比例%'])
  sheet.addRow(['华东优先模板', '上海仓', 60])
  sheet.addRow(['华东优先模板', '广州黄埔仓', 40])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

describe('customer plan and customer order flow', () => {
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
        planningBufferPct: '120',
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
        planningBufferPct: '120',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.008' },
        ],
      })
      .expect(400)
  })

  it('creates a customer plan with per-warehouse 120 percent buffered quantities', async () => {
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
        planningBufferPct: '120',
        splits: [
          { warehouseId: 'WH-001', splitQtyTon: '8.000' },
          { warehouseId: 'WH-003', splitQtyTon: '8.000' },
        ],
      })
      .expect(201)

    expect(response.body.row.totalBoxQty).toBe(1000)
    expect(response.body.row.totalBufferedQtyTon).toBe('19.200')
    expect(response.body.row.totalBufferExtraQtyTon).toBe('3.200')
    expect(response.body.row.splits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          warehouseId: 'WH-001',
          splitBoxQty: 500,
          bufferedQtyTon: '9.600',
          bufferExtraQtyTon: '1.600',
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
        planningBufferPct: '120',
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
        planningBufferPct: '125',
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
      planningBufferPct: '125.00',
      totalBufferedQtyTon: '30.000',
      totalBufferExtraQtyTon: '6.000',
    })
    expect(updated.body.row.splits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          warehouseId: 'WH-001',
          splitQtyTon: '16.000',
          splitBoxQty: 1000,
          bufferedQtyTon: '20.000',
        }),
        expect.objectContaining({
          warehouseId: 'WH-003',
          splitQtyTon: '8.000',
          splitBoxQty: 500,
          bufferedQtyTon: '10.000',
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

    const order = await agent
      .post('/api/customer-orders')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '16.000',
      })
      .expect(201)

    expect(order.body.row.qtyTon).toBe('16.000')

    const inventory = await pool.query<{ on_hand_qty_ton: string }>(
      `select on_hand_qty_ton from inventories where id = 'INV-PICKUP-SAFETY'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(8)
  })

  it('updates and soft deletes customer orders', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-orders')
      .send({
        id: 'ORDER-EDITABLE',
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-10',
        qtyTon: '8.000',
      })
      .expect(201)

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

    await agent.delete('/api/customer-orders/ORDER-EDITABLE').expect(200)
    const listed = await agent.get('/api/customer-orders').expect(200)
    expect(listed.body.rows.some((row: { id: string }) => row.id === 'ORDER-EDITABLE')).toBe(false)
    const retained = await pool.query<{ status: string }>(
      "select status from actual_pickups where id = 'ORDER-EDITABLE'",
    )
    expect(retained.rows).toEqual([{ status: 'deleted' }])
  })

  it('bulk deletes selected customer orders', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const id of ['ORDER-BULK-1', 'ORDER-BULK-2', 'ORDER-BULK-KEEP']) {
      await agent
        .post('/api/customer-orders')
        .send({
          id,
          customerId: 'CUST-001',
          warehouseId: 'WH-001',
          productId: 'SKU-001',
          outboundDate: id === 'ORDER-BULK-1' ? '2026-06-10' : id === 'ORDER-BULK-2' ? '2026-06-11' : '2026-06-12',
          qtyTon: '8.000',
        })
        .expect(201)
    }

    const deleted = await agent
      .post('/api/customer-orders/bulk-delete')
      .send({ ids: ['ORDER-BULK-1', 'ORDER-BULK-2'] })
      .expect(200)

    expect(deleted.body).toMatchObject({ deletedCount: 2 })
    const listed = await agent.get('/api/customer-orders').expect(200)
    const ids = listed.body.rows.map((row: { id: string }) => row.id)
    expect(ids).not.toContain('ORDER-BULK-1')
    expect(ids).not.toContain('ORDER-BULK-2')
    expect(ids).toContain('ORDER-BULK-KEEP')
  })

  it('marks customer orders before the system date as expired', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/customer-orders')
      .send({
        id: 'ORDER-EXPIRED',
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2000-01-01',
        qtyTon: '8.000',
      })
      .expect(201)

    const listed = await agent.get('/api/customer-orders').expect(200)
    expect(listed.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ORDER-EXPIRED', isExpired: true }),
      ]),
    )
  })

  it('uses already-warehoused shipments in the non-blocking customer order coverage estimate', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-PICKUP-FEASIBLE',
        shipmentCode: 'SHIP-PICKUP-FEASIBLE',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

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

  it('does not double-count shipments already entered into inventory in customer order feasibility', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-PICKUP-ENTERED',
        shipmentCode: 'SHIP-PICKUP-ENTERED',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    await agent.post('/api/shipments/SHIP-PICKUP-ENTERED/enter-inventory').send({}).expect(200)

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

  it('calculates customs and CIQ dates with holidays and makeup workdays', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/business-calendar').send({ date: '2026-06-02', kind: 'holiday', name: '测试节假日' }).expect(201)
    await agent.post('/api/business-calendar').send({ date: '2026-06-06', kind: 'makeup_workday', name: '测试调休' }).expect(201)

    const response = await agent
      .post('/api/shipments/calculate-dates')
      .send({
        eta: '2026-06-01',
        customsDays: 2,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(200)

    expect(response.body.expectedCustomsCompleteDate).toBe('2026-06-04')
    expect(response.body.expectedCiqCertificationDate).toBe('2026-06-05')
    expect(response.body.expectedWarehouseDate).toBe('2026-06-06')
  })

  it('returns SKU trend points for plan, buffered plan, customer orders and forecast inventory balance', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({ id: 'INV-TREND-OPENING', warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: '16.000' })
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
        planningBufferPct: '120',
        splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
      })
      .expect(201)
    await agent
      .post('/api/customer-orders')
      .send({
        customerId: 'CUST-001',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        outboundDate: '2026-06-01',
        qtyTon: '8.000',
      })
      .expect(201)
    await pool.query('delete from inventory_snapshots where product_id = $1', ['SKU-001'])

    const trend = await agent
      .get('/api/inspection/sku-trend?productId=SKU-001&from=2026-06-01&to=2026-06-02&today=2026-06-01')
      .expect(200)

    // 订单接管 6/1：当日预测出库只剩真实订单；计划尾段 6/2 按日速率 8 吨（放大后 9.6 吨）归集
    expect(trend.body.openingInventoryWarning).toContain('期初库存快照')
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
        bufferedPlannedQtyTon: '9.600',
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
