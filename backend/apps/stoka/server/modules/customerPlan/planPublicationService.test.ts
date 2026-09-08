import { describe, expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { CurrentUser } from '../../shared/types.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { createMockFeishuBitableClient, MOCK_BITABLE_APP_TOKEN, MOCK_FIELD_MAPPING, MOCK_ORDER_TABLE_ID, MOCK_PLAN_TABLE_ID } from '../feishuBitable/feishuBitableMockFixture.js'
import { saveBitableSettings } from '../feishuBitable/feishuBitableSettings.js'
import { syncFeishuBitable } from '../feishuBitable/feishuBitableSyncService.js'
import { getPlanPublication, publishPlanAmplifications, acknowledgePlanPublication } from './planPublicationService.js'
import { listCustomerPlans } from './customerPlanService.js'

const admin: CurrentUser = { id: 'USER-ADMIN', role: 'admin', username: 'admin', displayName: '示例推送人' }
async function setup() {
  const pool = await createTestPool(true)
  const runtime = { mode: 'mock' as const, openApiBaseUrl: 'https://open.feishu.cn', client: createMockFeishuBitableClient() }
  await saveBitableSettings(pool, admin.id, { bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID, orderTableId: MOCK_ORDER_TABLE_ID, mapping: MOCK_FIELD_MAPPING })
  await syncFeishuBitable(pool, runtime, admin, { syncPlans: true, syncOrders: true })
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
    expect((await getPlanPublication(pool, admin)).publication?.unread).toBe(false)
    await withTransaction(pool, (client) => acknowledgePlanPublication(client, viewer, status.publication!.revision))
    expect((await getPlanPublication(pool, viewer)).publication?.unread).toBe(false)
  })
  it('does not republish unchanged values and rejects stale publication or plan revisions', async () => {
    const { pool, plan, viewer } = await setup()
    const changes = [{ planId: plan.id, amplificationPct: '130.00', expectedRevision: plan.amplificationRevision }]
    await withTransaction(pool, (client) => publishPlanAmplifications(client, admin, changes, 0))
    const first = await getPlanPublication(pool, viewer)
    const updated = (await listCustomerPlans(pool, {}))[0]
    const same = await withTransaction(pool, (client) => publishPlanAmplifications(client, admin, [{ ...changes[0], expectedRevision: updated.amplificationRevision }], 1))
    expect(same.updatedCount).toBe(0)
    expect(await getPlanPublication(pool, viewer)).toEqual(first)
    await expect(withTransaction(pool, (client) => publishPlanAmplifications(client, admin, changes, 0))).rejects.toMatchObject({ status: 409 })
    await expect(withTransaction(pool, (client) => publishPlanAmplifications(client, admin, changes, 1))).rejects.toMatchObject({ status: 409 })
  })
  it('does not apply a published map to a different Feishu source', async () => {
    const { pool, plan } = await setup()
    await withTransaction(pool, (client) => publishPlanAmplifications(client, admin, [{ planId: plan.id, amplificationPct: '150.00', expectedRevision: plan.amplificationRevision }], 0))
    await pool.query("update plan_amplification_publications set source_key = 'different-source'")
    expect((await listCustomerPlans(pool, {}))[0].amplificationPct).toBe('100.00')
  })
})
