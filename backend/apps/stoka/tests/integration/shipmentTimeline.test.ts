// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

async function createInventory(agent: Awaited<ReturnType<typeof loginAdmin>>, id: string, onHandQtyTon: string) {
  await agent
    .post('/api/inventories')
    .send({
      id,
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      onHandQtyTon,
      allocatedQtyTon: '0.000',
      frozenQtyTon: '0.000',
      safetyStockQtyTon: '0.000',
      balanceDate: '2026-06-01',
    })
    .expect(201)
}

async function createShipment(agent: Awaited<ReturnType<typeof loginAdmin>>, id: string, quantityTon = '16.000') {
  await agent
    .post('/api/shipments')
    .send({
      id,
      shipmentCode: id,
      productId: 'SKU-001',
      quantityTon,
      targetWarehouseId: 'WH-001',
      eta: '2026-06-01',
      customsDays: 0,
      customsInspectionDays: 0,
      ciqDays: 0,
      portToWarehouseDays: 0,
    })
    .expect(201)
}

describe('shipment timeline', () => {
  it('calculates the six shipment timing parameters into milestone dates', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/business-calendar').send({ date: '2026-06-06', kind: 'makeup_workday', name: '测试调休' }).expect(201)

    const response = await agent
      .post('/api/shipments/calculate-dates')
      .send({
        eta: '2026-06-01',
        arrivalDelayDays: 2,
        customsDays: 2,
        customsInspectionDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 2,
      })
      .expect(200)

    expect(response.body).toMatchObject({
      arrivalDelayDays: 2,
      customsDays: 2,
      customsInspectionDays: 1,
      ciqDays: 1,
      portToWarehouseDays: 2,
      expectedArrivalDate: '2026-06-03',
      expectedCustomsInspectionCompleteDate: '2026-06-04',
      expectedCustomsCompleteDate: '2026-06-06',
      expectedCiqCertificationDate: '2026-06-08',
      expectedWarehouseDate: '2026-06-10',
      expectedAvailableDate: '2026-06-10',
    })
  })

  it('rejects every shipment stage outside the shared 0-365 integer boundary', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = {
      eta: '2026-06-01',
      arrivalDelayDays: 0,
      customsInspectionDays: 0,
      customsDays: 0,
      ciqDays: 0,
      portToWarehouseDays: 0,
    }

    for (const field of ['arrivalDelayDays', 'customsInspectionDays', 'customsDays', 'ciqDays', 'portToWarehouseDays']) {
      await agent
        .post('/api/shipments/calculate-dates')
        .send({ ...base, [field]: 366 })
        .expect(400, { message: '供应周期天数必须是 0-365 的整数' })
    }
  })

  it('falls back only for absent shipment timing fields and rejects explicit empty values on create and update', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const invalidByField = {
      arrivalDelayDays: null,
      customsInspectionDays: '',
      customsDays: [],
      ciqDays: {},
      portToWarehouseDays: null,
    } as const
    const base = {
      eta: '2026-06-01',
      arrivalDelayDays: 0,
      customsInspectionDays: 0,
      customsDays: 0,
      ciqDays: 0,
      portToWarehouseDays: 0,
    }
    for (const [field, invalidValue] of Object.entries(invalidByField)) {
      await agent.post('/api/shipments/calculate-dates').send({ ...base, [field]: invalidValue })
        .expect(400, { message: '供应周期天数必须是 0-365 的整数' })
    }

    await agent.post('/api/shipments').send({
      id: 'SHIP-STRICT-TIMING-UPDATE', shipmentCode: 'SHIP-STRICT-TIMING-UPDATE',
      productId: 'SKU-001', quantityTon: '16.000', targetWarehouseId: 'WH-001', eta: '2026-06-01',
    }).expect(201)
    for (const [field, invalidValue] of Object.entries(invalidByField)) {
      await agent.patch('/api/shipments/SHIP-STRICT-TIMING-UPDATE').send({ [field]: invalidValue })
        .expect(400, { message: '供应周期天数必须是 0-365 的整数' })
    }
    const stored = (await pool.query<{
      arrival_delay_days: number
      customs_inspection_days: number
      customs_days: number
      ciq_days: number
      port_to_warehouse_days: number
    }>(
      `select arrival_delay_days, customs_inspection_days, customs_days, ciq_days, port_to_warehouse_days
       from shipments where id = 'SHIP-STRICT-TIMING-UPDATE'`,
    )).rows[0]
    expect(stored).toEqual({
      arrival_delay_days: 0,
      customs_inspection_days: 0,
      customs_days: 7,
      ciq_days: 0,
      port_to_warehouse_days: 3,
    })
  })

  it('rejects shipment quantities that would be rounded or overflow numeric(12,3)', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = {
      shipmentCode: 'SHIP-NUMERIC-BOUNDARY',
      productId: 'SKU-001',
      targetWarehouseId: 'WH-001',
      eta: '2026-06-01',
    }

    await agent.post('/api/shipments').send({ ...base, quantityTon: '1.0001' }).expect(400)
    await agent.post('/api/shipments').send({ ...base, quantityTon: '1000000000' }).expect(400)
  })

  it('persists per-shipment delay and inspection timing for inventory coverage', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent.post('/api/business-calendar').send({ date: '2026-06-06', kind: 'makeup_workday', name: '测试调休' }).expect(201)

    const created = await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-TIMELINE-001',
        shipmentCode: 'SHIP-TIMELINE-001',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        arrivalDelayDays: 2,
        customsDays: 2,
        customsInspectionDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 2,
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      arrivalDelayDays: 2,
      customsInspectionDays: 1,
      expectedArrivalDate: '2026-06-03',
      expectedCustomsInspectionCompleteDate: '2026-06-04',
      expectedCustomsCompleteDate: '2026-06-06',
      expectedWarehouseDate: '2026-06-10',
      expectedAvailableDate: '2026-06-10',
    })

    const listed = await agent.get('/api/shipments').expect(200)
    expect(listed.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'SHIP-TIMELINE-001',
          arrival_delay_days: 2,
          customs_inspection_days: 1,
          expected_customs_inspection_complete_date: expect.stringMatching(/^2026-06-04/),
          expected_customs_complete_date: expect.stringMatching(/^2026-06-06/),
          expected_warehouse_date: expect.stringMatching(/^2026-06-10/),
        }),
      ]),
    )

    const inbound = await pool.query<{ expected_customs_inspection_complete_date: unknown; expected_customs_complete_date: unknown; expected_warehouse_date: unknown }>(
      `select expected_customs_inspection_complete_date,
              expected_customs_complete_date,
              expected_warehouse_date
       from shipments
       where id = 'SHIP-TIMELINE-001'`,
    )
    const expectedInspectionDate = inbound.rows[0].expected_customs_inspection_complete_date
    const expectedCustomsDate = inbound.rows[0].expected_customs_complete_date
    const expectedWarehouseDate = inbound.rows[0].expected_warehouse_date
    expect(expectedInspectionDate instanceof Date ? expectedInspectionDate.toISOString().slice(0, 10) : expectedInspectionDate).toBe('2026-06-04')
    expect(expectedCustomsDate instanceof Date ? expectedCustomsDate.toISOString().slice(0, 10) : expectedCustomsDate).toBe('2026-06-06')
    expect(expectedWarehouseDate instanceof Date ? expectedWarehouseDate.toISOString().slice(0, 10) : expectedWarehouseDate).toBe('2026-06-10')
  })

  it('acknowledges inventory reminders for due shipments across all page viewers', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-REMINDER-001',
        shipmentCode: 'SHIP-REMINDER-001',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
      })
      .expect(201)

    const response = await agent
      .post('/api/shipments/SHIP-REMINDER-001/inventory-reminder/notify')
      .send({})
      .expect(200)

    expect(response.body.row).toMatchObject({
      id: 'SHIP-REMINDER-001',
      inventory_reminder_notified_by: 'USER-ADMIN',
    })
    expect(response.body.row.inventory_reminder_notified_at).toEqual(expect.any(String))

    const listed = await agent.get('/api/shipments').expect(200)
    expect(listed.body.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'SHIP-REMINDER-001',
          inventory_reminder_notified_at: expect.any(String),
          inventory_reminder_notified_by: 'USER-ADMIN',
        }),
      ]),
    )

    const logs = await pool.query<{ action_type: string; object_type: string; object_id: string }>(
      `select action_type, object_type, object_id
       from operation_logs
       where object_id = 'SHIP-REMINDER-001'
       order by created_at desc`,
    )
    expect(logs.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action_type: 'notify_inventory_reminder',
          object_type: 'shipment',
          object_id: 'SHIP-REMINDER-001',
        }),
      ]),
    )
  })

  it('enters a shipment into inventory once and can undo the inventory delta', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-SHIPMENT-ENTRY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        allocatedQtyTon: '2.000',
        frozenQtyTon: '1.000',
        safetyStockQtyTon: '0.500',
        balanceDate: '2026-06-01',
      })
      .expect(201)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-INVENTORY-001',
        shipmentCode: 'SHIP-INVENTORY-001',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
      })
      .expect(201)

    const entered = await agent
      .post('/api/shipments/SHIP-INVENTORY-001/enter-inventory')
      .send({})
      .expect(200)

    expect(entered.body.row).toBeUndefined()
    expect(entered.body.shipment).toMatchObject({
      shipmentId: 'SHIP-INVENTORY-001',
      inventoryEntered: true,
      inventoryEnteredBy: 'USER-ADMIN',
      inventoryEntrySnapshotId: expect.any(String),
    })
    expect(entered.body.shipment.inventoryEnteredAt).toEqual(expect.any(String))
    expect(entered.body.inventory).toMatchObject({
      id: 'INV-SHIPMENT-ENTRY',
      onHandQtyTon: '26.000',
      allocatedQtyTon: '2.000',
      frozenQtyTon: '1.000',
      safetyStockQtyTon: '0.500',
      updateSource: 'shipment:SHIP-INVENTORY-001',
    })

    await agent
      .post('/api/shipments/SHIP-INVENTORY-001/enter-inventory')
      .send({})
      .expect(200)

    const afterRepeat = await pool.query<{ on_hand_qty_ton: string }>(
      `select on_hand_qty_ton
       from inventories
       where id = 'INV-SHIPMENT-ENTRY'`,
    )
    const shipmentSnapshots = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventory_snapshots
       where source = 'shipment:SHIP-INVENTORY-001'`,
    )
    expect(Number(afterRepeat.rows[0].on_hand_qty_ton)).toBe(26)
    expect(shipmentSnapshots.rows[0].count).toBe('1')
    const afterEnterShipment = await pool.query<{
      inventory_reminder_notified_at: string | null
      inventory_reminder_notified_by: string | null
    }>(
      `select inventory_reminder_notified_at, inventory_reminder_notified_by
       from shipments
       where id = 'SHIP-INVENTORY-001'`,
    )
    expect(afterEnterShipment.rows[0].inventory_reminder_notified_at).not.toBeNull()
    expect(afterEnterShipment.rows[0].inventory_reminder_notified_by).toBe('USER-ADMIN')

    const undo = await agent
      .post('/api/shipments/SHIP-INVENTORY-001/undo-inventory-entry')
      .send({})
      .expect(200)

    expect(undo.body.row).toBeUndefined()
    expect(undo.body.shipment).toMatchObject({
      shipmentId: 'SHIP-INVENTORY-001',
      inventoryEntered: false,
      inventoryEnteredAt: null,
      inventoryEnteredBy: null,
      inventoryEntrySnapshotId: null,
    })
    expect(undo.body.inventory).toMatchObject({
      id: 'INV-SHIPMENT-ENTRY',
      onHandQtyTon: '10.000',
      updateSource: 'shipment:SHIP-INVENTORY-001:undo',
    })

    const logs = await pool.query<{ action_type: string; object_type: string; object_id: string }>(
      `select action_type, object_type, object_id
       from operation_logs
       where object_id = 'SHIP-INVENTORY-001'
       order by created_at`,
    )
    expect(logs.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action_type: 'shipment_enter_inventory',
          object_type: 'shipment',
          object_id: 'SHIP-INVENTORY-001',
        }),
        expect.objectContaining({
          action_type: 'shipment_undo_inventory_entry',
          object_type: 'shipment',
          object_id: 'SHIP-INVENTORY-001',
        }),
      ]),
    )
  })

  it('does not overwrite an existing inventory reminder notification while entering inventory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createInventory(agent, 'INV-SHIPMENT-NOTIFY-PRESERVE', '10.000')
    await createShipment(agent, 'SHIP-NOTIFY-PRESERVE')
    await pool.query(
      `update shipments
       set inventory_reminder_notified_at = '2026-06-05T08:00:00Z',
           inventory_reminder_notified_by = 'USER-JESSIE'
       where id = 'SHIP-NOTIFY-PRESERVE'`,
    )

    await agent.post('/api/shipments/SHIP-NOTIFY-PRESERVE/enter-inventory').send({}).expect(200)

    const shipment = await pool.query<{
      inventory_reminder_notified_at: Date | string | null
      inventory_reminder_notified_by: string | null
    }>(
      `select inventory_reminder_notified_at, inventory_reminder_notified_by
       from shipments
       where id = 'SHIP-NOTIFY-PRESERVE'`,
    )
    const notifiedAt = shipment.rows[0].inventory_reminder_notified_at
    expect(notifiedAt instanceof Date ? notifiedAt.toISOString() : notifiedAt).toBe('2026-06-05T08:00:00.000Z')
    expect(shipment.rows[0].inventory_reminder_notified_by).toBe('USER-JESSIE')
  })

  it('removes an entered shipment from history by undoing inventory and clearing history fields', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createInventory(agent, 'INV-SHIPMENT-HISTORY-ENTERED', '10.000')
    await createShipment(agent, 'SHIP-HISTORY-ENTERED')
    await agent.post('/api/shipments/SHIP-HISTORY-ENTERED/enter-inventory').send({}).expect(200)

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-ENTERED/remove-from-history')
      .send({})
      .expect(200)

    expect(response.body.row).toMatchObject({
      id: 'SHIP-HISTORY-ENTERED',
      inventory_reminder_notified_at: null,
      inventory_reminder_notified_by: null,
      inventory_entered_at: null,
      inventory_entered_by: null,
      inventory_entry_snapshot_id: null,
    })
    const inventory = await pool.query<{ on_hand_qty_ton: string; update_source: string }>(
      `select on_hand_qty_ton, update_source
       from inventories
       where id = 'INV-SHIPMENT-HISTORY-ENTERED'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(10)
    expect(inventory.rows[0].update_source).toBe('shipment:SHIP-HISTORY-ENTERED:undo')

    const logs = await pool.query<{ action_type: string; object_type: string; object_id: string; new_value: Record<string, unknown> }>(
      `select action_type, object_type, object_id, new_value
       from operation_logs
       where object_id = 'SHIP-HISTORY-ENTERED'
       order by created_at`,
    )
    expect(logs.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action_type: 'shipment_remove_from_history',
          object_type: 'shipment',
          object_id: 'SHIP-HISTORY-ENTERED',
          new_value: expect.objectContaining({
            inventoryAdjustment: expect.objectContaining({
              warehouseId: 'WH-001',
              productId: 'SKU-001',
              quantityTon: '16.000',
            }),
          }),
        }),
      ]),
    )
  })

  it('treats a shipment snapshot marker without entered time as entered when removing from history', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createInventory(agent, 'INV-SHIPMENT-HISTORY-PARTIAL', '10.000')
    await createShipment(agent, 'SHIP-HISTORY-PARTIAL')
    await agent.post('/api/shipments/SHIP-HISTORY-PARTIAL/enter-inventory').send({}).expect(200)
    await pool.query(
      `update shipments
       set inventory_entered_at = null,
           inventory_entered_by = null
       where id = 'SHIP-HISTORY-PARTIAL'`,
    )

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-PARTIAL/remove-from-history')
      .send({})
      .expect(200)

    expect(response.body.row).toMatchObject({
      id: 'SHIP-HISTORY-PARTIAL',
      inventory_reminder_notified_at: null,
      inventory_reminder_notified_by: null,
      inventory_entered_at: null,
      inventory_entered_by: null,
      inventory_entry_snapshot_id: null,
    })
    const inventory = await pool.query<{ on_hand_qty_ton: string; update_source: string }>(
      `select on_hand_qty_ton, update_source
       from inventories
       where id = 'INV-SHIPMENT-HISTORY-PARTIAL'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(10)
    expect(inventory.rows[0].update_source).toBe('shipment:SHIP-HISTORY-PARTIAL:undo')
  })

  it('removes a notified but unentered shipment from history without changing inventory', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createShipment(agent, 'SHIP-HISTORY-UNENTERED')
    await agent.post('/api/shipments/SHIP-HISTORY-UNENTERED/inventory-reminder/notify').send({}).expect(200)

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-UNENTERED/remove-from-history')
      .send({})
      .expect(200)

    expect(response.body.row).toMatchObject({
      id: 'SHIP-HISTORY-UNENTERED',
      inventory_reminder_notified_at: null,
      inventory_reminder_notified_by: null,
      inventory_entered_at: null,
      inventory_entered_by: null,
      inventory_entry_snapshot_id: null,
    })
    const inventorySnapshots = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventory_snapshots
       where source like 'shipment:SHIP-HISTORY-UNENTERED%'`,
    )
    expect(inventorySnapshots.rows[0].count).toBe('0')
  })

  it('rejects removing a shipment from history before arrival confirmation', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createShipment(agent, 'SHIP-HISTORY-UNCONFIRMED')

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-UNCONFIRMED/remove-from-history')
      .send({})
      .expect(400)

    expect(response.body).toEqual({ message: '船期尚未确认到货，不能移出历史' })
    const shipment = await pool.query<{
      inventory_reminder_notified_at: string | null
      inventory_reminder_notified_by: string | null
      inventory_entered_at: string | null
    }>(
      `select inventory_reminder_notified_at, inventory_reminder_notified_by, inventory_entered_at
       from shipments
       where id = 'SHIP-HISTORY-UNCONFIRMED'`,
    )
    expect(shipment.rows[0]).toMatchObject({
      inventory_reminder_notified_at: null,
      inventory_reminder_notified_by: null,
      inventory_entered_at: null,
    })
  })

  it('rolls back remove-from-history when undo would make inventory negative', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createInventory(agent, 'INV-SHIPMENT-HISTORY-NEGATIVE', '10.000')
    await createShipment(agent, 'SHIP-HISTORY-NEGATIVE')
    await agent.post('/api/shipments/SHIP-HISTORY-NEGATIVE/enter-inventory').send({}).expect(200)
    await pool.query(
      `update inventories
       set on_hand_qty_ton = '10.000',
           available_qty_ton = '10.000',
           update_source = 'manual_test_lower_without_snapshot'
       where id = 'INV-SHIPMENT-HISTORY-NEGATIVE'`,
    )
    const beforeSnapshots = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventory_snapshots
       where source like 'shipment:SHIP-HISTORY-NEGATIVE%'`,
    )

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-NEGATIVE/remove-from-history')
      .send({})
      .expect(400)

    expect(response.body).toEqual({ message: '撤销后库存余量不能小于 0' })
    const inventory = await pool.query<{ on_hand_qty_ton: string; update_source: string }>(
      `select on_hand_qty_ton, update_source
       from inventories
       where id = 'INV-SHIPMENT-HISTORY-NEGATIVE'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(10)
    expect(inventory.rows[0].update_source).toBe('manual_test_lower_without_snapshot')
    const afterSnapshots = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventory_snapshots
       where source like 'shipment:SHIP-HISTORY-NEGATIVE%'`,
    )
    expect(afterSnapshots.rows[0].count).toBe(beforeSnapshots.rows[0].count)
    const shipment = await pool.query<{
      inventory_reminder_notified_at: string | null
      inventory_entered_at: string | null
      inventory_entry_snapshot_id: string | null
    }>(
      `select inventory_reminder_notified_at, inventory_entered_at, inventory_entry_snapshot_id
       from shipments
       where id = 'SHIP-HISTORY-NEGATIVE'`,
    )
    expect(shipment.rows[0].inventory_reminder_notified_at).not.toBeNull()
    expect(shipment.rows[0].inventory_entered_at).not.toBeNull()
    expect(shipment.rows[0].inventory_entry_snapshot_id).toEqual(expect.any(String))
  })

  it('rejects removing from history after a newer inventory snapshot for the same warehouse and SKU', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await createInventory(agent, 'INV-SHIPMENT-HISTORY-UNDO-GUARD', '10.000')
    await createShipment(agent, 'SHIP-HISTORY-UNDO-GUARD')
    await agent.post('/api/shipments/SHIP-HISTORY-UNDO-GUARD/enter-inventory').send({}).expect(200)

    await agent
      .post('/api/inventories/align')
      .send({
        id: 'INV-SHIPMENT-HISTORY-UNDO-GUARD',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '40.000',
        balanceDate: '2026-06-02',
        reason: '后续盘点覆盖船期录入',
      })
      .expect(200)

    const response = await agent
      .post('/api/shipments/SHIP-HISTORY-UNDO-GUARD/remove-from-history')
      .send({})
      .expect(400)

    expect(response.body.message).toBe('该库存已被后续调整覆盖，请先手动核对后再撤销')
    const inventory = await pool.query<{ on_hand_qty_ton: string }>(
      `select on_hand_qty_ton
       from inventories
       where id = 'INV-SHIPMENT-HISTORY-UNDO-GUARD'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(40)
    const shipment = await pool.query<{
      inventory_reminder_notified_at: string | null
      inventory_entered_at: string | null
      inventory_entry_snapshot_id: string | null
    }>(
      `select inventory_reminder_notified_at, inventory_entered_at, inventory_entry_snapshot_id
       from shipments
       where id = 'SHIP-HISTORY-UNDO-GUARD'`,
    )
    expect(shipment.rows[0].inventory_reminder_notified_at).not.toBeNull()
    expect(shipment.rows[0].inventory_entered_at).not.toBeNull()
    expect(shipment.rows[0].inventory_entry_snapshot_id).toEqual(expect.any(String))
  })

  it('requires both shipment access and inventory write permission to remove a shipment from history', async () => {
    const { app, pool } = await createSeededTestApp()
    const admin = await loginAdmin(app)
    const jessie = await login(app, 'jessie', TEST_ONLY_PASSWORDS.compatibleUser)

    await createShipment(admin, 'SHIP-HISTORY-PERMISSION')
    await admin.post('/api/shipments/SHIP-HISTORY-PERMISSION/inventory-reminder/notify').send({}).expect(200)

    for (const role of ['upstream_singapore', 'upstream_china']) {
      await pool.query('update users set role = $1 where username = $2', [role, 'jessie'])

      const response = await jessie
        .post('/api/shipments/SHIP-HISTORY-PERMISSION/remove-from-history')
        .send({})
        .expect(403)

      expect(response.body).toEqual({ message: '无权访问' })
    }
  })

  it('rejects undo after a newer inventory snapshot for the same warehouse and SKU', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-SHIPMENT-UNDO-GUARD',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-UNDO-GUARD',
        shipmentCode: 'SHIP-UNDO-GUARD',
        productId: 'SKU-001',
        quantityTon: '16.000',
        targetWarehouseId: 'WH-001',
        eta: '2026-06-01',
        customsDays: 0,
        customsInspectionDays: 0,
        ciqDays: 0,
        portToWarehouseDays: 0,
      })
      .expect(201)

    const entered = await agent
      .post('/api/shipments/SHIP-UNDO-GUARD/enter-inventory')
      .send({})
      .expect(200)
    expect(entered.body.inventory).toMatchObject({
      id: 'INV-SHIPMENT-UNDO-GUARD',
      onHandQtyTon: '26.000',
      updateSource: 'shipment:SHIP-UNDO-GUARD',
    })

    await agent
      .post('/api/inventories/align')
      .send({
        id: 'INV-SHIPMENT-UNDO-GUARD',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '40.000',
        balanceDate: '2026-06-02',
        reason: '后续盘点覆盖船期录入',
      })
      .expect(200)

    const undo = await agent
      .post('/api/shipments/SHIP-UNDO-GUARD/undo-inventory-entry')
      .send({})
      .expect(400)

    expect(undo.body.message).toBe('该库存已被后续调整覆盖，请先手动核对后再撤销')

    const stock = await pool.query<{ on_hand_qty_ton: string }>(
      `select on_hand_qty_ton
       from inventories
       where id = 'INV-SHIPMENT-UNDO-GUARD'`,
    )
    expect(Number(stock.rows[0].on_hand_qty_ton)).toBe(40)

    const shipment = await pool.query<{ inventory_entered_at: string | null; inventory_entry_snapshot_id: string | null }>(
      `select inventory_entered_at, inventory_entry_snapshot_id
       from shipments
       where id = 'SHIP-UNDO-GUARD'`,
    )
    expect(shipment.rows[0].inventory_entered_at).not.toBeNull()
    expect(shipment.rows[0].inventory_entry_snapshot_id).toEqual(expect.any(String))
  })
})
