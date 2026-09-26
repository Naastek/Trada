// @vitest-environment node
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp.js'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials.js'
import { insertInventoryProjectionFixture } from '../fixtures/inventoryProjection.js'
import { getMatrixRiskBadges } from '../../server/modules/inspection/matrixRiskBadges.js'
import { getFullMatrix } from '../../server/modules/inspection/inspectionService.js'

afterEach(() => vi.useRealTimers())

describe('matrix risk badge authorization and independent scope', () => {
  it('ignores page filters but retains account scope and requires matrix permission', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-07T04:00:00Z'))
    const { app, pool } = await createSeededTestApp()
    await insertInventoryProjectionFixture(pool)
    await pool.query(`update actual_pickups set status = 'cancelled'`)
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await request(app).get('/api/inspection/risk-badges').expect(401)
    const baseline = await admin.get('/api/inspection/risk-badges?planModel=daily_linear').expect(200)
    expect(baseline.body).toMatchObject({ from: '2026-09-07', to: '2026-10-06', grain: 'week', incomplete: false })
    // Two warehouse/SKU episodes, even though each continues across weeks.
    expect(baseline.body.counts.plan_risk).toBe(2)
    expect(baseline.body.counts.missing).toBe(baseline.body.counts.plan_risk)
    const filtered = await admin.get('/api/inspection/risk-badges').query({ planModel: 'daily_linear', customerIds: 'CUST-001', productIds: 'NONE', from: '2000-01-01' }).expect(200)
    expect(filtered.body).toEqual(baseline.body)
    await admin.put('/api/user-preferences/customer-scope').send({ userId: 'USER-JESSIE', customerIds: ['CUST-001'] }).expect(200)
    const restricted = request.agent(app)
    await restricted.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    const scoped = await restricted.get('/api/inspection/risk-badges').query({ customerIds: 'PROJECTION-CUSTOMER', planModel: 'daily_linear' }).expect(200)
    expect(scoped.body.counts).toEqual({ missing: 0, plan_risk: 0, critical: 0, risk: 0 })
    expect(Object.values(scoped.body.firstTargets).every(target => target === null)).toBe(true)
    await admin.get('/api/inspection/full-matrix').query({ from: '2026-09-07', to: '2026-10-06', alertKind: 'invalid' }).expect(400)
    const riskRows = await admin.get('/api/inspection/full-matrix').query({ from: '2026-09-07', to: '2026-10-06', today: '2026-09-07', alertKind: 'plan_risk', planModel: 'daily_linear' }).expect(200)
    expect(riskRows.body.rows.length).toBeGreaterThan(0)
    for (const row of riskRows.body.rows) expect(Object.values(row.cells).some((cell: unknown) => (cell as { planRisk: boolean }).planRisk)).toBe(true)
  })

  it('counts recovered then recurring shortages separately, including two within one week', async () => {
    const { pool } = await createSeededTestApp()
    await insertInventoryProjectionFixture(pool)
    await pool.query(`update customer_plans set status = 'cancelled'`)
    await pool.query(`update actual_pickups set status = 'cancelled'`)
    await pool.query(`update inventories set balance_date = '2026-09-06'`)
    await pool.query(`update actual_pickups set status = 'posted', outbound_date = '2026-09-07', qty_ton = 120, box_qty = 12000 where id = 'PROJECTION-ORDER-NEXT'`)
    await pool.query(`update actual_pickups set status = 'posted', outbound_date = '2026-09-11', qty_ton = 10, box_qty = 1000 where id = 'PROJECTION-ORDER-BASE'`)
    await pool.query(`update actual_pickups set status = 'posted', outbound_date = '2026-09-21', qty_ton = 50, box_qty = 5000 where id = 'PROJECTION-ORDER-OLD'`)
    // Weekly source dates remain Sunday; the existing delay moves the expected
    // warehouse arrival into Wednesday/Monday without weakening source checks.
    await pool.query(`update shipment_schedule_lines set available_date = '2026-09-06', delay_days = 3, quantity_ton = 20 where id = 'PROJECTION-ARRIVAL-NEXT'`)
    await pool.query(`update shipment_schedule_lines set available_date = '2026-09-13', schedule_week = 37, delay_days = 1, quantity_ton = 20 where id = 'PROJECTION-ARRIVAL-OLD'`)

    const badges = await getMatrixRiskBadges(pool, { planModel: 'daily_linear' }, '2026-09-07')
    expect(badges.counts.missing).toBe(3)
    expect(badges.counts.plan_risk).toBe(0)
    expect(badges.firstTargets.missing).toMatchObject({ productId: 'PROJECTION-SKU', warehouseId: 'PROJECTION-EAST', periodKey: '2026-09-07' })
    const weekly = await getFullMatrix(pool, { from: badges.from, to: badges.to, today: badges.from, grain: 'week', planModel: 'daily_linear' })
    const row = weekly.rows.find(value => value.warehouseId === 'PROJECTION-EAST')!
    expect(row.cells['2026-09-07'].riskEventStarts).toEqual(['2026-09-07', '2026-09-11'])
    expect(row.cells['2026-09-28'].riskEventStarts).toEqual(['2026-09-21'])

    // A partial arrival that never restores a nonnegative daily balance must
    // not manufacture a second episode, even across weekly boundaries.
    await pool.query(`update shipment_schedule_lines set quantity_ton = 5 where id = 'PROJECTION-ARRIVAL-NEXT'`)
    const stillShort = await getMatrixRiskBadges(pool, { planModel: 'daily_linear' }, '2026-09-07')
    expect(stillShort.counts.missing).toBe(1)

    // Several warning weeks before one future shortage refer to that same
    // episode, rather than inflating either warning category by card count.
    await pool.query(`update actual_pickups set status = 'cancelled'`)
    await pool.query(`update actual_pickups set status = 'posted', outbound_date = '2026-10-05', qty_ton = 200, box_qty = 20000 where id = 'PROJECTION-ORDER-NEXT'`)
    const upcoming = await getMatrixRiskBadges(pool, { planModel: 'daily_linear' }, '2026-09-07')
    expect(upcoming.counts).toEqual({ missing: 1, plan_risk: 0, critical: 1, risk: 1 })
    expect(upcoming.firstTargets.risk?.periodKey).toBe('2026-09-07')
    expect(upcoming.firstTargets.critical?.periodKey).toBe('2026-09-28')
  })
})
