// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import type { RestoreMaintenanceBarrier } from '../backup/restoreMaintenanceBarrier.js'
import { saveFeishuInventorySettings } from '../feishuSheets/feishuInventorySettings.js'
import {
  FEISHU_DAILY_SYNC_CRON,
  FEISHU_DAILY_SYNC_TIMEZONE,
  runFeishuDailySyncCycle,
  startFeishuDailySyncScheduler,
} from './feishuDailySyncScheduler.js'

const inventorySourceUrl = 'https://ytbkvvs8wb.feishu.cn/wiki/RqPlwz2BQiqmSakAbo8cnZuNnwg?sheet=1kOJyy'
const inventoryRules = {
  totalRowPolicy: 'include' as const,
  sheetProductMappings: { 土维艺: 'SKU-001' },
  ignoredSheetNames: [] as string[],
  warehouseMappings: { SHANGHAI: 'WH-001' },
}

function inventoryWorkbook() {
  return {
    spreadsheetToken: 'daily-sync-sheet-token',
    title: '库存与在途',
    sourceUrl: inventorySourceUrl,
    revision: 7,
    sheets: [
      {
        sheetId: 'sheet-yellow',
        title: '土维艺',
        index: 0,
        hidden: false,
        rowCount: 5,
        columnCount: 4,
        values: [
          ['土维艺', '仓库', '库存', '37'],
          [null, null, null, 37],
          [null, 'SHANGHAI', 12, 0],
          ['库存日期', '2026-09-01'],
          ['船期更新日期', '2026-09-02'],
        ],
      },
    ],
  }
}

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
        feishuInventoryRuntime: {
          nodeEnv: 'test',
          credentialsRuntime: {
            mode: 'mock',
            openApiBaseUrl: 'https://open.feishu.cn',
          },
          readWorkbook,
        },
      }),
    })

    await scheduledTask?.()

    expect(query).not.toHaveBeenCalled()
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

  it('skips when inventory source is not configured and commits when configured', async () => {
    const pool = await createTestPool(true)
    const unconfigured = await runFeishuDailySyncCycle({
      pool,
      feishuInventoryRuntime: {
        nodeEnv: 'test',
        credentialsRuntime: { mode: 'mock', openApiBaseUrl: 'https://open.feishu.cn' },
        readWorkbook: async () => inventoryWorkbook(),
      },
    })
    expect(unconfigured).toEqual({ inventory: 'skipped' })

    await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: inventorySourceUrl,
      rules: inventoryRules,
      expectedRevision: null,
    })

    const configured = await runFeishuDailySyncCycle({
      pool,
      feishuInventoryRuntime: {
        nodeEnv: 'test',
        credentialsRuntime: { mode: 'mock', openApiBaseUrl: 'https://open.feishu.cn' },
        readWorkbook: async () => inventoryWorkbook(),
      },
    })
    expect(configured).toEqual({ inventory: 'success' })
    const audit = await pool.query<{ user_id: string | null; new_value: { source?: string; result?: string; trigger?: string } }>(
      "select user_id, new_value from operation_logs where action_type = 'feishu_scheduled_sync' order by created_at",
    )
    expect(audit.rows).toEqual([
      expect.objectContaining({ user_id: null, new_value: expect.objectContaining({ source: 'inventory', result: 'skipped', trigger: 'scheduled' }) }),
      expect.objectContaining({ user_id: null, new_value: expect.objectContaining({ source: 'inventory', result: 'success', trigger: 'scheduled' }) }),
    ])
  })

  it('persists inventory failure status after the calculation transaction rolls back', async () => {
    const pool = await createTestPool(true)
    await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: inventorySourceUrl,
      rules: inventoryRules,
      expectedRevision: null,
    })

    await expect(runFeishuDailySyncCycle({
      pool,
      feishuInventoryRuntime: {
        nodeEnv: 'test',
        credentialsRuntime: { mode: 'mock', openApiBaseUrl: 'https://open.feishu.cn' },
        readWorkbook: async () => {
          const broken = inventoryWorkbook()
          broken.sheets[0].values[2] = [null, 'UNKNOWN_WH', 12, 0]
          return broken
        },
      },
    })).resolves.toEqual({ inventory: 'failed' })

    expect((await pool.query("select last_sync_status from feishu_inventory_settings where id = 'default'")).rows)
      .toEqual([{ last_sync_status: 'failed' }])
  })

  it('keeps inventory state intact and records only an unknown audit when commit outcome is unknown', async () => {
    const pool = await createTestPool(true)
    await saveFeishuInventorySettings(pool, 'USER-ADMIN', {
      sourceUrl: inventorySourceUrl,
      rules: inventoryRules,
      expectedRevision: null,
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
      feishuInventoryRuntime: {
        nodeEnv: 'test',
        credentialsRuntime: { mode: 'mock', openApiBaseUrl: 'https://open.feishu.cn' },
        readWorkbook: async () => inventoryWorkbook(),
      },
    })).resolves.toEqual({ inventory: 'unknown' })

    expect((await pool.query("select last_sync_status from feishu_inventory_settings where id = 'default'")).rows)
      .not.toEqual([{ last_sync_status: 'failed' }])
    expect((await pool.query("select new_value from operation_logs where action_type = 'feishu_scheduled_sync' order by created_at")).rows)
      .toEqual([
        expect.objectContaining({ new_value: expect.objectContaining({ source: 'inventory', result: 'unknown', reason: 'commit_outcome_unknown' }) }),
      ])
  })
})
