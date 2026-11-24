import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { CurrentUser } from '../../shared/types.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { createCurrentFeishuPlanFixture, installCurrentFeishuTestSource } from '../../../tests/fixtures/feishuSource.js'
import { getPlanPublication, publishPlanAmplifications, acknowledgePlanPublication } from './planPublicationService.js'
import { listCustomerPlans } from './customerPlanService.js'

const admin: CurrentUser = { id: 'USER-ADMIN', role: 'admin', username: 'admin', displayName: '示例推送人' }
async function setup() {
  const pool = await createTestPool(true)
  const source = await installCurrentFeishuTestSource(pool)
  await createCurrentFeishuPlanFixture(pool, admin.id, source, {
    id: 'PLAN-PUB-1',
    customerId: 'CUST-001',
    productId: 'SKU-001',
    planStartDate: '2026-09-01',
    planEndDate: '2026-09-30',
    totalBoxQty: 100,
    splits: [{ warehouseId: 'WH-001', splitBoxQty: 100 }],
  })
  const plan = (await listCustomerPlans(pool, {}))[0]
  await pool.query(`insert into users (id, username, display_name, role, password_hash) values ('PUB-VIEWER', 'pub-viewer', '示例读者', 'dashboard_viewer', 'not-a-login-hash')`)
  const viewer: CurrentUser = { id: 'PUB-VIEWER', role: 'dashboard_viewer', username: 'pub-viewer', displayName: '示例读者' }
  return { pool, plan, viewer }
}

describe('explicit publication of plan amplification', () => {
  it('ignores historical ratios until explicitly pushed and preserves raw quantities', async () => {
    const { pool, plan, viewer } = await setup()
    await pool.query('update customer_plans set amplification_pct = 150 where id = $1', [plan.id])
    expect((await listCustomerPlans(pool, {}))[0].amplificationPct).toBe('100.00')
    expect(await getPlanPublication(pool, viewer)).toEqual({ version: 0, publication: null })
    const sourceBefore = (await pool.query('select total_qty_ton, total_box_qty from customer_plans where id = $1', [plan.id])).rows
    await withTransaction(pool, (client) => publishPlanAmplifications(client, admin, [{ planId: plan.id, amplificationPct: '150.00', expectedRevision: plan.amplificationRevision }], 0))
    expect((await listCustomerPlans(pool, {}))[0].amplificationPct).toBe('150.00')
    expect((await pool.query('select total_qty_ton, total_box_qty from customer_plans where id = $1', [plan.id])).rows).toEqual(sourceBefore)
    const status = await getPlanPublication(pool, viewer)
    expect(status.version).toBe(1)
    expect(status.publication).toMatchObject({ unread: true, publisherName: admin.displayName })
    await acknowledgePlanPublication(pool, viewer, status.publication!.revision)
    expect((await getPlanPublication(pool, viewer)).publication!.unread).toBe(false)
    await expect(withTransaction(pool, (client) => publishPlanAmplifications(client, admin, [{ planId: plan.id, amplificationPct: '160.00', expectedRevision: plan.amplificationRevision }], 0)))
      .rejects.toMatchObject({ status: 409, details: { code: 'STOKA_PLAN_PUBLICATION_CONFLICT' } })
  })

  it('skips publishing when amplification ratios are unchanged', async () => {
    const { pool, plan, viewer } = await setup()
    const result = await withTransaction(pool, (client) => publishPlanAmplifications(client, admin, [{ planId: plan.id, amplificationPct: '100.00', expectedRevision: plan.amplificationRevision }], 0))
    expect(result).toEqual({ updatedCount: 0 })
    expect(await getPlanPublication(pool, viewer)).toEqual({ version: 0, publication: null })
  })
})
