// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import type { RestoreMaintenanceBarrier } from '../backup/restoreMaintenanceBarrier.js'
import {
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_TABLE_ID,
  MOCK_PLAN_TABLE_ID,
  createMockFeishuBitableClient,
} from '../feishuBitable/feishuBitableMockFixture.js'
import { saveBitableSettings } from '../feishuBitable/feishuBitableSettings.js'
import {
  FEISHU_DAILY_SYNC_CRON,
  FEISHU_DAILY_SYNC_TIMEZONE,
  runFeishuDailySyncCycle,
  startFeishuDailySyncScheduler,
} from './feishuDailySyncScheduler.js'

describe('Feishu daily sync scheduler', () => {
  it('registers exactly one Beijing 09:00 task without running it at startup or overlapping a running cycle', async () => {
    let scheduledTask: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledTask = task
        return { stop: vi.fn() }
      }),
    }
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const run = vi.fn(async () => gate)
    const releaseWriter = vi.fn(async () => undefined)
    const restoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release: releaseWriter })),
      enterMaintenance: vi.fn(),
    } as RestoreMaintenanceBarrier

    startFeishuDailySyncScheduler({ scheduler, restoreMaintenanceBarrier, run })

    expect(scheduler.schedule).toHaveBeenCalledWith(
      FEISHU_DAILY_SYNC_CRON,
      expect.any(Function),
      { noOverlap: true, timezone: FEISHU_DAILY_SYNC_TIMEZONE },
    )
    expect(run).not.toHaveBeenCalled()
    const first = scheduledTask?.()
    const second = scheduledTask?.()
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1))
    expect(releaseWriter).not.toHaveBeenCalled()
    release?.()
    await Promise.all([first, second])
    expect(releaseWriter).toHaveBeenCalledTimes(1)
  })

  it('skips without reading Feishu or PostgreSQL while restore maintenance is exclusive', async () => {
    let scheduledTask: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledTask = task
        return { stop: vi.fn() }
      }),
    }
    const query = vi.fn()
    const listRecords = vi.fn()
    const readWorkbook = vi.fn()
    const restoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => null),
      enterMaintenance: vi.fn(),
    } as RestoreMaintenanceBarrier
    const systemAudit = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    startFeishuDailySyncScheduler({
      scheduler,
      restoreMaintenanceBarrier,
      run: () => runFeishuDailySyncCycle({
        pool: { query } as Queryable,
        feishuBitableRuntime: {
          mode: 'mock',
          openApiBaseUrl: 'https://open.feishu.cn',
          client: { listRecords } as never,
        },
        feishuInventoryRuntime: {
          nodeEnv: 'test',
          credentialsRuntime: {
            mode: 'mock',
            openApiBaseUrl: 'https://open.feishu.cn',
            client: { listRecords } as never,
          },
          readWorkbook,
        },
      }),
    })

    await scheduledTask?.()

    expect(query).not.toHaveBeenCalled()
    expect(listRecords).not.toHaveBeenCalled()
    expect(readWorkbook).not.toHaveBeenCalled()
    expect(systemAudit).toHaveBeenCalledWith(
      'Stoka Feishu scheduled sync skipped during restore maintenance',
      expect.objectContaining({
        actionType: 'feishu_scheduled_sync',
        actor: 'system',
        result: 'skipped',
        reason: 'restore_maintenance',
      }),
    )
    systemAudit.mockRestore()
  })

  it('releases the restore writer lease after a failed cycle and preserves both failures', async () => {
    let scheduledTask: (() => void | Promise<void>) | undefined
    const scheduler = {
      schedule: vi.fn((_expression: string, task: () => void | Promise<void>) => {
        scheduledTask = task
        return { stop: vi.fn() }
      }),
    }
    const runError = new Error('scheduled sync failed')
    const releaseError = new Error('writer lease release failed')
    const releaseWriter = vi.fn(async () => { throw releaseError })
    const restoreMaintenanceBarrier = {
      tryEnterWriter: vi.fn(async () => ({ provesNoLiveRestore: true, release: releaseWriter })),
      enterMaintenance: vi.fn(),
    } as RestoreMaintenanceBarrier

    startFeishuDailySyncScheduler({
      scheduler,
      restoreMaintenanceBarrier,
      run: vi.fn(async () => { throw runError }),
    })

    const outcome = await scheduledTask?.().catch((error: unknown) => error)

    expect(releaseWriter).toHaveBeenCalledTimes(1)
    expect(outcome).toBeInstanceOf(AggregateError)
    expect((outcome as AggregateError).errors).toEqual([runError, releaseError])
  })

  it('commits a configured Bitable refresh and records an independently skipped inventory source', async () => {
    const pool = await createTestPool(true)
    const bitableRuntime = {
      mode: 'mock' as const,
      openApiBaseUrl: 'https://open.feishu.cn',
      client: createMockFeishuBitableClient(),
    }
    await saveBitableSettings(pool, 'USER-ADMIN', {
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      orderTableId: MOCK_ORDER_TABLE_ID,
      mapping: MOCK_FIELD_MAPPING,
    })

    const result = await runFeishuDailySyncCycle({
      pool,
      feishuBitableRuntime: bitableRuntime,
      feishuInventoryRuntime: { nodeEnv: 'test', credentialsRuntime: bitableRuntime },
    })

    expect(result).toEqual({ bitable: 'success', inventory: 'skipped' })
    expect((await pool.query("select id from customer_plans where status <> 'deleted'")).rows).toHaveLength(1)
    expect((await pool.query("select id from actual_pickups where status = 'posted'")).rows).toHaveLength(1)
    const audit = await pool.query<{ user_id: string | null; new_value: { source?: string; result?: string; trigger?: string } }>(
      "select user_id, new_value from operation_logs where action_type = 'feishu_scheduled_sync' order by created_at",
    )
    expect(audit.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: null, new_value: expect.objectContaining({ source: 'bitable', result: 'success', trigger: 'scheduled' }) }),
      expect.objectContaining({ user_id: null, new_value: expect.objectContaining({ source: 'inventory', result: 'skipped', trigger: 'scheduled' }) }),
    ]))
  })

  it('persists Bitable failure status and run history after the calculation transaction rolls back', async () => {
    const pool = await createTestPool(true)
    const base = createMockFeishuBitableClient()
    const bitableRuntime = {
      mode: 'mock' as const,
      openApiBaseUrl: 'https://open.feishu.cn',
      client: {
        ...base,
        async listRecords() {
          throw new Error('scheduled Bitable read failed')
        },
      },
    }
    await saveBitableSettings(pool, 'USER-ADMIN', {
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      orderTableId: MOCK_ORDER_TABLE_ID,
      mapping: MOCK_FIELD_MAPPING,
    })

    await expect(runFeishuDailySyncCycle({
      pool,
      feishuBitableRuntime: bitableRuntime,
      feishuInventoryRuntime: { nodeEnv: 'test', credentialsRuntime: bitableRuntime },
    })).resolves.toEqual({ bitable: 'failed', inventory: 'skipped' })

    expect((await pool.query("select last_sync_status, last_sync_error from feishu_bitable_settings where id = 'default'")).rows)
      .toEqual([expect.objectContaining({ last_sync_status: 'failed', last_sync_error: expect.stringContaining('scheduled Bitable read failed') })])
    expect((await pool.query("select status, error_message, triggered_by from feishu_bitable_sync_runs order by finished_at desc limit 1")).rows)
      .toEqual([expect.objectContaining({ status: 'failed', error_message: expect.stringContaining('scheduled Bitable read failed'), triggered_by: null })])
  })

  it('keeps connector state intact and records only an unknown audit when commit outcome is unknown', async () => {
    const pool = await createTestPool(true)
    const bitableRuntime = {
      mode: 'mock' as const,
      openApiBaseUrl: 'https://open.feishu.cn',
      client: createMockFeishuBitableClient(),
    }
    await saveBitableSettings(pool, 'USER-ADMIN', {
      bitableAppToken: MOCK_BITABLE_APP_TOKEN,
      planTableId: MOCK_PLAN_TABLE_ID,
      orderTableId: MOCK_ORDER_TABLE_ID,
      mapping: MOCK_FIELD_MAPPING,
    })
    let commitReported = false
    const commitUnknownPool = {
      query: (text: string, values?: unknown[]) => pool.query(text, values),
      connect: async () => {
        const client = await pool.connect()
        return {
          query: async (text: string, values?: unknown[]) => {
            const result = await client.query(text, values)
            if (!commitReported && text.trim().toLowerCase() === 'commit') {
              commitReported = true
              throw new Error('transport disconnected after commit')
            }
            return result
          },
          release: (error?: unknown) => client.release(error),
        }
      },
    } as Queryable & TransactionCapable

    await expect(runFeishuDailySyncCycle({
      pool: commitUnknownPool,
      feishuBitableRuntime: bitableRuntime,
      feishuInventoryRuntime: { nodeEnv: 'test', credentialsRuntime: bitableRuntime },
    })).resolves.toEqual({ bitable: 'unknown', inventory: 'skipped' })

    expect((await pool.query("select last_sync_status from feishu_bitable_settings where id = 'default'")).rows)
      .toEqual([{ last_sync_status: 'success' }])
    expect((await pool.query("select status from feishu_bitable_sync_runs order by finished_at desc limit 1")).rows)
      .toEqual([{ status: 'success' }])
    expect((await pool.query("select new_value from operation_logs where action_type = 'feishu_scheduled_sync' order by created_at")).rows)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ new_value: expect.objectContaining({ source: 'bitable', result: 'unknown', reason: 'commit_outcome_unknown' }) }),
        expect.objectContaining({ new_value: expect.objectContaining({ source: 'inventory', result: 'skipped' }) }),
      ]))
  })
})
