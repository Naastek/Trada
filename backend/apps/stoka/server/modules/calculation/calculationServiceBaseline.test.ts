// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb'
import { insertInventoryProjectionFixture } from '../../../tests/fixtures/inventoryProjection'
import { installCurrentFeishuInventorySource } from '../../../tests/fixtures/feishuInventorySource'
import { installCurrentFeishuTestSource } from '../../../tests/fixtures/feishuSource'
import { runCalculation } from './calculationService'

async function installProjectionFeishuSources(pool: Awaited<ReturnType<typeof createTestPool>>) {
  const source = await installCurrentFeishuTestSource(pool)
  // pg-mem does not apply the shared fixture's `id = any($2::text[])` update.
  await pool.query(
    'update customer_plans set source = $1, feishu_record_id = coalesce(feishu_record_id, id) where id = $2',
    [source.planSource, 'PROJECTION-PLAN'],
  )
  for (const id of ['PROJECTION-ORDER-OLD', 'PROJECTION-ORDER-BASE', 'PROJECTION-ORDER-NEXT']) {
    await pool.query(
      'update actual_pickups set source = $1, feishu_record_id = coalesce(feishu_record_id, id) where id = $2',
      [source.orderSource, id],
    )
  }
  await installCurrentFeishuInventorySource(pool, {
    snapshotId: 'PROJECTION-TRANSIT',
    snapshotDate: '2026-09-01',
    inventoryIds: ['PROJECTION-INV-EAST', 'PROJECTION-INV-SOUTH'],
  })
}

describe('calculation service inventory baseline state', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['2026-09-01T15:59:59.999Z', '2026-09-01'],
    ['2026-09-01T16:00:00.000Z', '2026-09-02'],
  ])('uses one Asia/Shanghai run date when today is omitted at %s', async (instant, expectedRunDate) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(instant)
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await installProjectionFeishuSources(pool)

    await pool.query("update inventories set balance_date = $1 where id = 'PROJECTION-INV-EAST'", [expectedRunDate])
    // The clock can cross midnight during the transaction; all downstream reads
    // must keep the date resolved before the run record was inserted.
    const driver = {
      query: async <T>(text: string, params?: unknown[]) => {
        const result = await pool.query<T>(text, params)
        if (text.startsWith('insert into calculation_runs')) {
          vi.setSystemTime(new Date(`${expectedRunDate}T16:00:00.000Z`))
        }
        return result
      },
    }
    const result = await runCalculation(driver, { trigger: 'automatic', actorId: 'PROJECTION-ADMIN' })
    const audit = await pool.query<{ new_value: { runDate: string } }>(
      `select new_value from operation_logs
       where object_type = 'calculation_run' and object_id = $1`,
      [result.calculationRunId],
    )

    expect(audit.rows[0]?.new_value.runDate).toBe(expectedRunDate)
    const futureAlerts = await pool.query(
      `select id from alerts where warehouse_id = 'PROJECTION-EAST'
       and reason = '库存有效日期晚于计算日期，无法确定当前库存'`,
    )
    expect(futureAlerts.rows).toEqual([])
  })

  it('emits an explicit missing-baseline alert without normal outputs for an unknown bucket', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await installProjectionFeishuSources(pool)
    await pool.query("delete from inventories where id = 'PROJECTION-INV-EAST'")
    const observedQueries: string[] = []
    const driver = {
      query: async <T>(text: string, params?: unknown[]) => {
        observedQueries.push(text)
        return pool.query<T>(text, params)
      },
    }

    await runCalculation(driver, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-02' })

    const alerts = await pool.query<{ plan_model: string; alert_type: string; reason: string }>(
      `select plan_model, alert_type, reason from alerts
       where warehouse_id = 'PROJECTION-EAST' and product_id = 'PROJECTION-SKU'
       order by plan_model, alert_type`,
    )
    expect(alerts.rows).toEqual([
      { plan_model: 'daily_linear', alert_type: 'master_data_missing', reason: '缺少库存基线，无法确定当前库存' },
      { plan_model: 'iso_week_linear', alert_type: 'master_data_missing', reason: '缺少库存基线，无法确定当前库存' },
    ])
    expect(Number((await pool.query<{ count: number }>(
      "select count(*) as count from allocations where source_warehouse_id = 'PROJECTION-EAST'",
    )).rows[0]?.count)).toBe(0)
    expect(Number((await pool.query<{ count: number }>(
      "select count(*) as count from shortages where warehouse_id = 'PROJECTION-EAST'",
    )).rows[0]?.count)).toBe(0)
    const observedSql = observedQueries.join('\n')
    expect(observedSql).toContain(`to_char(i.balance_date, 'YYYY-MM-DD')`)
    expect(observedSql).toContain(`to_char(p.plan_start_date, 'YYYY-MM-DD')`)
    expect(observedSql).toContain(`to_char(ap.outbound_date, 'YYYY-MM-DD')`)
  })

  it('keeps missing transit unknown but treats a current empty snapshot as explicit zero inbound', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await installProjectionFeishuSources(pool)
    await pool.query('delete from shipment_schedule_lines')
    await pool.query('delete from shipment_schedule_snapshots')
    // Keep published plan demand after deducting September's posted orders, so
    // an explicit zero-inbound snapshot can still produce a real shortage.
    await pool.query(
      "update actual_pickups set qty_ton = 100, box_qty = 10000 where id = 'PROJECTION-ORDER-BASE'",
    )

    const unknown = await runCalculation(pool, {
      trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-02',
    })
    expect(unknown.resultsByModel.daily_linear).toMatchObject({
      allocations: [], shortages: [], replenishmentRequirements: [],
    })
    expect(Number((await pool.query<{ count: number }>(
      `select count(*)::int as count
       from alerts
       where alert_type = 'master_data_missing'
         and reason = '缺少当前在途快照，无法完整计算库存预测'`,
    )).rows[0]?.count)).toBeGreaterThan(0)
    expect(Number((await pool.query<{ count: number }>(
      'select count(*)::int as count from shortages',
    )).rows[0]?.count)).toBe(0)

    await pool.query(
      `insert into shipment_schedule_snapshots
         (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
          file_sha256, is_current, confirmed_by)
       values ('PROJECTION-EMPTY-TRANSIT', '2026-09-01', 2026, 'PROJECTION-TEMPLATE',
         'PROJECTION 模板', '{}'::jsonb, 'synthetic-empty-projection-fixture', true, 'PROJECTION-ADMIN')`,
    )
    await installCurrentFeishuInventorySource(pool, {
      snapshotId: 'PROJECTION-EMPTY-TRANSIT',
      snapshotDate: '2026-09-01',
      inventoryIds: ['PROJECTION-INV-EAST', 'PROJECTION-INV-SOUTH'],
    })
    const explicitEmpty = await runCalculation(pool, {
      trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-02',
    })
    expect(explicitEmpty.resultsByModel.daily_linear.shortages.length).toBeGreaterThan(0)
    expect(Number((await pool.query<{ count: number }>(
      `select count(*)::int as count
       from alerts
       where alert_type = 'master_data_missing'
         and reason = '缺少当前在途快照，无法完整计算库存预测'`,
    )).rows[0]?.count)).toBe(0)
  })

  it('keeps only an omitted SKU unknown when a current mixed-date snapshot covers other products', async () => {
    const pool = await createTestPool(false)
    await insertInventoryProjectionFixture(pool)
    await installProjectionFeishuSources(pool)
    await pool.query(
      "update shipment_schedule_snapshots set sheet_sources = $1::jsonb where id = 'PROJECTION-TRANSIT'",
      [JSON.stringify([{ sheetName: '其他产品', productId: 'PROJECTION-OTHER', inventoryDate: '2026-09-01', transitDate: '2026-09-01', scheduleYear: 2026 }])],
    )

    const result = await runCalculation(pool, { trigger: 'manual', actorId: 'PROJECTION-ADMIN', today: '2026-09-02' })
    expect(result.resultsByModel.daily_linear).toMatchObject({ allocations: [], shortages: [], replenishmentRequirements: [] })
    expect(Number((await pool.query<{ count: number }>(
      `select count(*)::int as count from alerts
       where alert_type = 'master_data_missing'
         and reason = '当前在途快照未包含该 SKU，无法完整计算库存预测'`,
    )).rows[0]?.count)).toBeGreaterThan(0)
  })
})
