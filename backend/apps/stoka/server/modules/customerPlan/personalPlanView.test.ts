import { describe, expect, it } from 'vitest'
import type { Queryable } from '../../shared/types.js'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { ensureSettingsRow, loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { feishuBitableSourceKey, parseFieldMapping } from '../feishuBitable/feishuBitableContract.js'
import { listCustomerPlans, listPlanSupplyInputs } from './customerPlanService.js'
import {
  PersonalPlanViewStore,
  effectivePlanAmplification,
  loadEffectivePlanAmplifications,
  personalPlanViewIdentity,
  personalPlanViewStore,
  runWithPersonalPlanViewForTest,
  runWithoutPersonalPlanView,
  withPersonalPlanView,
} from './personalPlanView.js'

function publicationPool(settings: unknown, sourceKey = 'source-current'): Queryable {
  return {
    async query() {
      await new Promise((resolve) => setTimeout(resolve, 1))
      return {
        rows: settings === undefined ? [] : [{ settings_json: settings, source_key: sourceKey }],
        rowCount: settings === undefined ? 0 : 1,
        command: 'SELECT', oid: 0, fields: [],
      }
    },
  }
}

function view(ownerId: string, identity: string, amplificationPct: string) {
  return {
    ownerId,
    identity,
    sessionFingerprint: `session-${ownerId}`,
    planSource: 'source-current',
    expectedRevisions: new Map([['PLAN-1', 3]]),
    amplificationOverrides: new Map([['PLAN-1', amplificationPct]]),
  }
}

describe('personal plan view isolation', () => {
  it('binds opaque tokens to both the user and login session', () => {
    const store = new PersonalPlanViewStore(() => 1_000)
    const first = store.create({
      ...view('USER-A', 'ignored', '150.00'),
    })
    const second = store.create({
      ...view('USER-B', 'ignored', '180.00'),
    })

    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(second.token).not.toBe(first.token)
    expect(store.get(first.token, 'USER-A', 'session-USER-A').amplificationOverrides.get('PLAN-1')).toBe('150.00')
    expect(() => store.get(first.token, 'USER-B', 'session-USER-B')).toThrow('不属于当前用户')
    expect(() => store.get(first.token, 'USER-A', 'another-session')).toThrow('不属于当前用户')
  })

  it('expires without persistence and returns a readable expiry code', () => {
    let now = 1_000
    const store = new PersonalPlanViewStore(() => now, 50)
    const created = store.create({ ...view('USER-A', 'ignored', '150.00') })
    now += 50
    try {
      store.get(created.token, 'USER-A', 'session-USER-A')
      throw new Error('expected expiry')
    } catch (error) {
      expect(error).toMatchObject({ status: 410, details: { code: 'STOKA_PLAN_VIEW_EXPIRED' } })
    }
  })

  it('rejects a token after its source plan revision changes', async () => {
    const mapping = parseFieldMapping(null)
    const source = feishuBitableSourceKey('app-token', 'plan-table', mapping.plans)!
    const created = personalPlanViewStore.create({
      ownerId: 'USER-A', sessionFingerprint: 'session-a', planSource: source,
      expectedRevisions: new Map([['PLAN-1', 3]]),
      amplificationOverrides: new Map([['PLAN-1', '150.00']]),
    })
    const pool: Queryable = {
      async query(text) {
        const rows = text.includes('from feishu_bitable_settings')
          ? [{ bitable_app_token: 'app-token', plan_table_id: 'plan-table', order_table_id: 'order-table', field_mapping_json: null }]
          : text.includes('from customer_plans')
            ? [{ id: 'PLAN-1', amplification_revision: 4 }]
            : []
        return { rows, rowCount: rows.length, command: 'SELECT', oid: 0, fields: [] } as never
      },
    }
    const request = {
      headers: { 'x-stoka-plan-view': created.token },
      originalUrl: '/api/inspection/full-matrix', method: 'GET', pool,
      currentUser: { id: 'USER-A', username: 'a', displayName: 'A', role: 'planner' },
      sessionID: 'session-a',
    }
    const error = await new Promise<unknown>((resolve) => {
      void withPersonalPlanView(request as never, {} as never, resolve as never)
    })
    expect(error).toMatchObject({ status: 410, details: { code: 'STOKA_PLAN_VIEW_STALE' } })
  })

  it('keeps simultaneous users isolated across asynchronous reads', async () => {
    const pool = publicationPool({ 'PLAN-1': '120.00', 'PLAN-2': '130.00' })
    const [first, second, baseline] = await Promise.all([
      runWithPersonalPlanViewForTest(view('USER-A', 'view-a', '150.00'), async () => {
        const settings = await loadEffectivePlanAmplifications(pool, 'source-current')
        return { identity: personalPlanViewIdentity(), plan: settings.get('PLAN-1'), other: settings.get('PLAN-2') }
      }),
      runWithPersonalPlanViewForTest(view('USER-B', 'view-b', '180.00'), async () => {
        const settings = await loadEffectivePlanAmplifications(pool, 'source-current')
        return { identity: personalPlanViewIdentity(), plan: settings.get('PLAN-1'), other: settings.get('PLAN-2') }
      }),
      loadEffectivePlanAmplifications(pool, 'source-current'),
    ])

    expect(first).toEqual({ identity: 'view-a', plan: '150.00', other: '130.00' })
    expect(second).toEqual({ identity: 'view-b', plan: '180.00', other: '130.00' })
    expect(baseline.get('PLAN-1')).toBe('120.00')
  })

  it('uses only a current-source publication, defaults missing entries, and rejects corrupt settings', async () => {
    const pool = publicationPool({ 'PLAN-1': '140.00', 'PLAN-BAD': '99.00' }, 'source-old')
    const settings = await loadEffectivePlanAmplifications(pool, 'source-current')
    expect(effectivePlanAmplification('PLAN-1', settings)).toBe('100.00')
    expect(effectivePlanAmplification('PLAN-MISSING', settings)).toBe('100.00')

    await expect(loadEffectivePlanAmplifications(
      publicationPool({ 'PLAN-BAD': '99.00' }),
      'source-current',
    )).rejects.toMatchObject({
      status: 500,
      details: { code: 'STOKA_PLAN_AMPLIFICATION_PUBLICATION_INVALID' },
    })
  })

  it('drops the personal context around shared calculations', async () => {
    const pool = publicationPool({ 'PLAN-1': '125.00' })
    const resolved = await runWithPersonalPlanViewForTest(view('USER-A', 'view-a', '175.00'), () => (
      runWithoutPersonalPlanView(async () => {
        expect(personalPlanViewIdentity()).toBeNull()
        return loadEffectivePlanAmplifications(pool, 'source-current')
      })
    ))
    expect(resolved.get('PLAN-1')).toBe('125.00')
  })

  it('changes only returned plan demand while preserving source rows and historical fields', async () => {
    const pool = await createTestPool(true)
    await ensureSettingsRow(pool)
    await pool.query(
      `update feishu_bitable_settings
       set bitable_app_token = 'app-personal-view-test',
           plan_table_id = 'tbl-plan-personal-view-test',
           order_table_id = 'tbl-order-personal-view-test'
       where id = 'default'`,
    )
    const source = await loadCurrentFeishuSourceKeys(pool)
    expect(source.plans).toBeTruthy()
    await pool.query(
      `insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
         amplification_pct, amplification_revision, planning_buffer_pct, total_buffered_qty_ton,
         total_buffer_extra_qty_ton, source, status, feishu_record_id)
       values ('PLAN-PERSONAL-VIEW', 'CUST-001', 'SKU-001', '2026-09-01', '2026-09-30',
               16, 1000, 180, 3, 100, 16, 0, $1, 'active', 'rec-personal-view')`,
      [source.plans],
    )
    await pool.query(
      `insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
         buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
       values ('SPLIT-PERSONAL-VIEW', 'PLAN-PERSONAL-VIEW', 'CUST-001', 'WH-001', 'SKU-001',
               16, 1000, 16, 1000, 0)`,
    )
    expect((await loadCurrentFeishuSourceKeys(pool)).plans).toBe(source.plans)
    expect((await pool.query(
      "select id from customer_plans where id = 'PLAN-PERSONAL-VIEW' and source = $1 and status <> 'deleted' and feishu_record_id is not null",
      [source.plans],
    )).rows).toHaveLength(1)

    const baseline = await listCustomerPlans(pool, {})
    expect(baseline).toHaveLength(1)
    expect(baseline[0].amplificationPct).toBe('100.00')

    await pool.query(
      `insert into plan_amplification_publications
        (id, version, revision, published_by, publisher_name, source_key, settings_json)
       values (1, 1, 'publication-1', 'USER-JUNYU', '王钧宇', $1, $2::jsonb)`,
      [source.plans, JSON.stringify({ 'PLAN-PERSONAL-VIEW': '140.00' })],
    )
    const published = await listCustomerPlans(pool, {})
    expect(published).toHaveLength(1)
    expect(published[0].amplificationPct).toBe('140.00')

    const personal = await runWithPersonalPlanViewForTest({
      ownerId: 'USER-JUNYU', identity: 'personal-view', sessionFingerprint: 'session-a',
      planSource: source.plans, expectedRevisions: new Map([['PLAN-PERSONAL-VIEW', 3]]),
      amplificationOverrides: new Map([['PLAN-PERSONAL-VIEW', '170.00']]),
    }, async () => ({
      plans: await listCustomerPlans(pool, {}),
      supply: await listPlanSupplyInputs(pool, { today: '2026-09-08', customerId: 'CUST-001' }),
    }))
    expect(personal.plans).toHaveLength(1)
    expect(personal.plans[0].amplificationPct).toBe('170.00')
    expect(personal.supply.find((row) => row.planId === 'PLAN-PERSONAL-VIEW')?.amplificationPct).toBe(170)

    const persisted = await pool.query<{ amplification_pct: string }>(
      "select amplification_pct from customer_plans where id = 'PLAN-PERSONAL-VIEW'",
    )
    expect(Number(persisted.rows[0].amplification_pct)).toBe(180)
    expect((await pool.query("select id from customer_plans where id = 'PLAN-PERSONAL-VIEW'")).rows).toHaveLength(1)
  })
})
