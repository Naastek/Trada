// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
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
})
