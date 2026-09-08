// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest'

import { schemaSql } from '../../db/schemaSql.js'
import type { Queryable, TransactionCapable } from '../../shared/types.js'
import { getInventoryImportTemplate } from '../inventory/inventoryImportTemplateService.js'
import { previewWeeklyShipmentSchedule } from '../shipment/shipmentWeeklyScheduleService.js'
import { createSnapshotCapableTestPool, createTestPool } from '../../../tests/fixtures/testDb.js'
import {
  confirmFeishuInventory,
  prepareFeishuInventoryConfirmation,
  previewFeishuInventory,
} from './feishuInventoryService.js'
import type { FeishuInventoryRuntime, FeishuInventorySourceRules } from './feishuInventorySettings.js'
import { feishuWorkbookDigest, prepareFeishuInventoryWorkbook } from './feishuInventoryWorkbook.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'

const actorId = 'USER-ADMIN'
const otherActorId = 'USER-JESSIE'
const templateId = 'INV-IMPORT-TPL-AASTAR'
const sourceUrl = 'https://tenant.feishu.cn/sheets/sht_service_test'
const sourceRules: FeishuInventorySourceRules = {
  totalRowPolicy: 'ignore',
  sheetProductMappings: { 土维艺: 'SKU-001', 紫维艺: 'SKU-002' },
  ignoredSheetNames: [] as string[],
  warehouseMappings: { SHANGHAI: 'WH-001', DALIAN: 'WH-009' },
}

type PreparedConfirmation = Awaited<ReturnType<typeof prepareFeishuInventoryConfirmation>>

function sheet(
  sheetId: string,
  title: string,
  values: unknown[][],
  index: number,
): FeishuSheetsWorkbook['sheets'][number] {
  return {
    sheetId,
    title,
    index,
    hidden: false,
    rowCount: values.length,
    columnCount: 4,
    values,
  }
}

function validWorkbook(): FeishuSheetsWorkbook {
  return {
    spreadsheetToken: 'sht_service_test',
    title: '库存与在途服务测试',
    sourceUrl,
    revision: 17,
    sheets: [
      sheet('sheet-product-a', '土维艺', [
        ['土维艺', '仓库', '库存', '37'],
        [null, null, null, 37],
        [null, 'SHANGHAI', 12, 0],
        ['库存日期', '2026-09-01'],
        ['船期更新日期', '2026-09-02'],
      ], 0),
      sheet('sheet-product-b', '紫维艺', [
        ['紫维艺', '仓库', '库存', '37'],
        [null, null, null, 37],
        [null, 'DALIAN', 9, 4.5],
        ['库存日期', '2026-09-03'],
        ['船期更新日期', '2026-09-04'],
      ], 1),
    ],
  }
}

function runtimeFor(workbook: FeishuSheetsWorkbook): FeishuInventoryRuntime {
  return {
    nodeEnv: 'test',
    credentialsRuntime: {
      mode: 'live',
      openApiBaseUrl: 'https://open.feishu.cn',
    },
    readWorkbook: async () => structuredClone(workbook),
  }
}

async function installFixture(pool: Queryable) {
  await pool.query(
    `insert into users (id, username, display_name, role, password_hash, status)
     values ($1, 'admin', '管理员', 'admin', 'test-only-hash', 'active'),
            ($2, 'jessie', '测试协作者', 'planner', 'test-only-hash', 'active')
     on conflict (id) do nothing`,
    [actorId, otherActorId],
  )
  await pool.query(
    `insert into products
      (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate, status)
     values ('SKU-001', 'SKU-001', '土维艺起酥油', '测试', '16kg/箱', 16, 62.5, 'active'),
            ('SKU-002', 'SKU-002', '紫维艺起酥油', '测试', '16kg/箱', 16, 62.5, 'active')
     on conflict (id) do nothing`,
  )
  await pool.query(
    `insert into warehouses
      (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ('WH-001', '02-SH', '上海仓', '上海', '测试', '星双耀港口大仓', 'active'),
            ('WH-009', '09-DL', '辽宁大连仓', '辽宁大连', '测试', '星双耀港口大仓', 'active')
     on conflict (id) do nothing`,
  )
  await pool.query(
    `insert into inventory_import_templates
      (id, name, is_default, total_row_policy, sheet_product_mappings, warehouse_column,
       quantity_column, data_start_row, quantity_unit, warehouse_mappings, ignored_sheet_names)
     values ($1, 'AAStar 货代模板', true, 'ignore', $2::jsonb, 'B', 'C', 3, 'ton', $3::jsonb, '[]'::jsonb)
     on conflict (id) do update set
       total_row_policy = excluded.total_row_policy,
       sheet_product_mappings = excluded.sheet_product_mappings,
       warehouse_column = excluded.warehouse_column,
       quantity_column = excluded.quantity_column,
       data_start_row = excluded.data_start_row,
       quantity_unit = excluded.quantity_unit,
       warehouse_mappings = excluded.warehouse_mappings,
       ignored_sheet_names = excluded.ignored_sheet_names`,
    [
      templateId,
      JSON.stringify({ 土维艺: 'SKU-001', 紫维艺: 'SKU-002' }),
      JSON.stringify({ SHANGHAI: 'WH-001', DALIAN: 'WH-009' }),
    ],
  )
  await pool.query("delete from inventories where id in ('INV-FEISHU-A', 'INV-FEISHU-B')")
  await pool.query(
    `insert into inventories
      (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
       frozen_qty_ton, safety_stock_qty_ton, expiry_date, balance_date, update_source, status)
     values ('INV-FEISHU-A', 'WH-001', 'SKU-001', 10, 6, 2, 2, 3, '2027-01-31', '2026-08-20', 'manual', 'normal'),
            ('INV-FEISHU-B', 'WH-009', 'SKU-002', 8, 6, 1, 1, 2, '2027-02-28', '2026-08-20', 'manual', 'normal')`,
  )
  await pool.query('delete from feishu_inventory_settings')
  await pool.query(
    `insert into feishu_inventory_settings
      (id, source_url, template_id, source_rules, revision, updated_by)
     values ('default', $1, null, $2::jsonb, 'settings-revision-1', $3)`,
    [sourceUrl, JSON.stringify(sourceRules), actorId],
  )
}

async function businessState(pool: Queryable) {
  const [inventories, inventorySnapshots, shipmentSnapshots, shipmentLines, previews] = await Promise.all([
    pool.query(`select id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
      safety_stock_qty_ton, expiry_date, balance_date, update_source, status
      from inventories where id in ('INV-FEISHU-A', 'INV-FEISHU-B') order by id`),
    pool.query("select * from inventory_snapshots where warehouse_id in ('WH-001', 'WH-009') order by id"),
    pool.query('select * from shipment_schedule_snapshots order by id'),
    pool.query('select * from shipment_schedule_lines order by id'),
    pool.query('select * from feishu_inventory_source_previews order by token_hash'),
  ])
  return JSON.parse(JSON.stringify({
    inventories: inventories.rows,
    inventorySnapshots: inventorySnapshots.rows,
    shipmentSnapshots: shipmentSnapshots.rows,
    shipmentLines: shipmentLines.rows,
    previews: previews.rows,
  })) as Record<string, unknown>
}

async function confirmInTransaction(
  pool: Queryable & TransactionCapable,
  prepared: PreparedConfirmation,
  options: { actor?: string; failLate?: () => void } = {},
) {
  const client = await pool.connect()
  await client.query('begin')
  try {
    const queryable: Queryable = options.failLate
      ? {
          query: async (sql, values) => {
            if (sql.includes('update feishu_inventory_settings set last_sync_at')) {
              options.failLate?.()
              throw new Error('late settings status fault')
            }
            return client.query(sql, values)
          },
        }
      : client
    const result = await confirmFeishuInventory(queryable, options.actor ?? actorId, prepared)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

async function previewAndPrepare(pool: Queryable, runtime = runtimeFor(validWorkbook())) {
  const preview = await previewFeishuInventory(pool, actorId, runtime)
  expect(preview.confirmationToken).toMatch(/^[\w-]{43}$/)
  const prepared = await prepareFeishuInventoryConfirmation(pool, actorId, preview.confirmationToken, runtime)
  return { preview, prepared, runtime }
}

async function replaceSourceRules(pool: Queryable, rules: FeishuInventorySourceRules): Promise<void> {
  await pool.query('update feishu_inventory_settings set source_rules = $1::jsonb', [JSON.stringify(rules)])
}

describe('Feishu inventory service', () => {
  it('persists product-specific stock and transit dates, including the source of a zero-arrival product', async () => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const workbook = validWorkbook()
    const runtime = runtimeFor(workbook)

    const preview = await previewFeishuInventory(pool, actorId, runtime)
    expect(preview).toMatchObject({
      summary: {
        inventoryRows: 2,
        inventoryChangedRows: 2,
        inventoryZeroRows: 0,
        transitRows: 1,
        transitTotalTon: '4.500',
      },
      sheets: [
        expect.objectContaining({ sheetName: '土维艺', inventoryDate: '2026-09-01', transitDate: '2026-09-02', transitRows: 0 }),
        expect.objectContaining({ sheetName: '紫维艺', inventoryDate: '2026-09-03', transitDate: '2026-09-04', transitRows: 1 }),
      ],
      errors: [],
    })
    expect(preview.confirmationToken).toMatch(/^[\w-]{43}$/)

    const prepared = await prepareFeishuInventoryConfirmation(pool, actorId, preview.confirmationToken, runtime)
    const confirmed = await confirmInTransaction(pool, prepared)

    const inventories = (await pool.query(
      `select id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton,
              safety_stock_qty_ton, expiry_date, balance_date, update_source
       from inventories where id in ('INV-FEISHU-A', 'INV-FEISHU-B') order by id`,
    )).rows
    expect(inventories.map((row) => ({
      ...row,
      balance_date: row.balance_date instanceof Date ? row.balance_date.toISOString().slice(0, 10) : String(row.balance_date).slice(0, 10),
      expiry_date: row.expiry_date instanceof Date ? row.expiry_date.toISOString().slice(0, 10) : String(row.expiry_date).slice(0, 10),
      on_hand_qty_ton: Number(row.on_hand_qty_ton),
      available_qty_ton: Number(row.available_qty_ton),
      allocated_qty_ton: Number(row.allocated_qty_ton),
      frozen_qty_ton: Number(row.frozen_qty_ton),
      safety_stock_qty_ton: Number(row.safety_stock_qty_ton),
    }))).toEqual([
      {
        id: 'INV-FEISHU-A', on_hand_qty_ton: 12, available_qty_ton: 8, allocated_qty_ton: 2,
        frozen_qty_ton: 2, safety_stock_qty_ton: 3, expiry_date: '2027-01-31',
        balance_date: '2026-09-01', update_source: 'feishu_sheets',
      },
      {
        id: 'INV-FEISHU-B', on_hand_qty_ton: 9, available_qty_ton: 7, allocated_qty_ton: 1,
        frozen_qty_ton: 1, safety_stock_qty_ton: 2, expiry_date: '2027-02-28',
        balance_date: '2026-09-03', update_source: 'feishu_sheets',
      },
    ])

    const snapshot = (await pool.query(
      `select id, snapshot_date, file_sha256, sheet_sources, source_document
       from shipment_schedule_snapshots where id = $1`,
      [confirmed.snapshotId],
    )).rows[0]
    expect(snapshot.file_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(snapshot.file_sha256).not.toBe(feishuWorkbookDigest(workbook))
    expect(snapshot.sheet_sources).toEqual([
      { sheetId: 'sheet-product-a', sheetName: '土维艺', productId: 'SKU-001', inventoryDate: '2026-09-01', transitDate: '2026-09-02', scheduleYear: 2026 },
      { sheetId: 'sheet-product-b', sheetName: '紫维艺', productId: 'SKU-002', inventoryDate: '2026-09-03', transitDate: '2026-09-04', scheduleYear: 2026 },
    ])
    expect(snapshot.source_document).toMatchObject({
      kind: 'feishu_sheets',
      title: workbook.title,
      spreadsheetToken: workbook.spreadsheetToken,
      sourceUrl,
      revision: workbook.revision,
      sha256: feishuWorkbookDigest(workbook),
    })
    expect(JSON.stringify(snapshot.source_document)).not.toContain('appSecret')
    expect((await pool.query('select product_id, quantity_ton from shipment_schedule_lines where snapshot_id = $1', [confirmed.snapshotId])).rows)
      .toEqual([{ product_id: 'SKU-002', quantity_ton: 4.5 }])

    const template = await getInventoryImportTemplate(pool, templateId)
    const xlsx = await prepareFeishuInventoryWorkbook(workbook, template, '2026-09-08')
    const legacyPreview = await previewWeeklyShipmentSchedule(pool, actorId, xlsx.buffer, {
      templateId,
      snapshotDate: '2026-09-03',
      scheduleYear: 2026,
    })
    expect(legacyPreview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringMatching(/不能回退预测/) }),
    ]))
    expect(legacyPreview.confirmationToken).toBeUndefined()
  })

  it('includes a configured total row as an independent warehouse in both inventory and transit', async () => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const workbook = validWorkbook()
    workbook.sheets[0].values.splice(3, 0, ['合计', 'TOTAL-WAREHOUSE', 15, 5])
    await replaceSourceRules(pool, {
      ...sourceRules,
      totalRowPolicy: 'include',
      warehouseMappings: { ...sourceRules.warehouseMappings, 'TOTAL-WAREHOUSE': 'WH-009' },
    })

    const preview = await previewFeishuInventory(pool, actorId, runtimeFor(workbook))

    expect(preview.errors).toEqual([])
    expect(preview.confirmationToken).toMatch(/^[\w-]{43}$/)
    expect(preview.summary).toMatchObject({ inventoryRows: 3, transitRows: 2, transitTotalTon: '9.500' })
    expect(preview.inventoryRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', warehouseName: '辽宁大连仓', quantityTon: '15.000' }),
    ]))
    expect(preview.transitRows).toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '土维艺', warehouseName: '辽宁大连仓', quantityTon: '5.000' }),
    ]))
  })

  it('rejects an included total row that duplicates a detail warehouse', async () => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const workbook = validWorkbook()
    workbook.sheets[0].values.splice(3, 0, ['合计', 'SHANGHAI', 12, 3])
    await replaceSourceRules(pool, { ...sourceRules, totalRowPolicy: 'include' })

    const preview = await previewFeishuInventory(pool, actorId, runtimeFor(workbook))

    expect(preview.confirmationToken).toBeUndefined()
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringMatching(/重复/) }),
    ]))
  })

  it.each([
    {
      label: 'invalid product date',
      change: (workbook: FeishuSheetsWorkbook) => { workbook.sheets[0].values[3] = ['库存日期', '2026-02-30'] },
      message: /日期|有效/,
    },
    {
      label: 'empty stock quantity',
      change: (workbook: FeishuSheetsWorkbook) => {
        workbook.sheets[0].values[2][2] = null
        workbook.sheets[1].values[2][2] = null
      },
      message: /库存余量|库存行/,
    },
    {
      label: 'unmatched warehouse',
      change: (workbook: FeishuSheetsWorkbook) => { workbook.sheets[0].values[2][1] = 'UNKNOWN-WAREHOUSE' },
      message: /未映射/,
    },
  ])('returns errors without a receipt or business writes for $label', async ({ change, message }) => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const before = await businessState(pool)
    const workbook = validWorkbook()
    change(workbook)

    const preview = await previewFeishuInventory(pool, actorId, runtimeFor(workbook))

    expect(preview.confirmationToken).toBeUndefined()
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ message: expect.stringMatching(message) }),
    ]))
    expect(await businessState(pool)).toEqual(before)
  })

  it('rejects a changed fresh Feishu read without consuming the valid receipt or writing business data', async () => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const first = validWorkbook()
    const changed = validWorkbook()
    changed.revision += 1
    changed.sheets[1].values[2][3] = 5
    let reads = 0
    const runtime = runtimeFor(first)
    runtime.readWorkbook = async () => structuredClone(reads++ === 0 ? first : changed)
    const preview = await previewFeishuInventory(pool, actorId, runtime)
    const before = await businessState(pool)

    await expect(prepareFeishuInventoryConfirmation(pool, actorId, preview.confirmationToken, runtime))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/飞书数据.*变化/) })
    expect(await businessState(pool)).toEqual(before)
  })

  it.each([
    {
      label: 'settings revision',
      mutate: async (pool: Queryable) => { await pool.query("update feishu_inventory_settings set revision = 'settings-revision-2'") },
    },
    {
      label: 'source rules',
      mutate: async (pool: Queryable) => {
        await pool.query('update feishu_inventory_settings set source_rules = $1::jsonb', [
          JSON.stringify({ ...sourceRules, totalRowPolicy: 'include' }),
        ])
      },
    },
    {
      label: 'current stock',
      mutate: async (pool: Queryable) => {
        await pool.query("update inventories set on_hand_qty_ton = 11, available_qty_ton = 7 where id = 'INV-FEISHU-A'")
      },
    },
    {
      label: 'current shipment snapshot',
      mutate: async (pool: Queryable) => {
        await pool.query(
          `insert into shipment_schedule_snapshots
            (id, snapshot_date, schedule_year, template_id, template_name, template_rules,
             file_sha256, is_current, confirmed_by, sheet_sources)
           values ('SHIP-SNAPSHOT-CONCURRENT', '2026-09-01', 2026, $1, 'AAStar 货代模板',
             '{}'::jsonb, 'concurrent-xlsx', true, $2, '[]'::jsonb)`,
          [templateId, actorId],
        )
      },
    },
    {
      label: 'credential runtime',
      mutate: async (_pool: Queryable, runtime: FeishuInventoryRuntime) => {
        delete runtime.readWorkbook
        runtime.credentialsRuntime.appId = 'cli_changed'
        runtime.credentialsRuntime.appSecret = 'secret-changed'
      },
    },
  ])('rejects confirmation after local $label changes and preserves that newer state', async ({ mutate }) => {
    const pool = await createTestPool(true)
    await installFixture(pool)
    const { prepared, runtime } = await previewAndPrepare(pool)
    await mutate(pool, runtime)
    const afterExternalChange = await businessState(pool)

    await expect(confirmInTransaction(pool, prepared)).rejects.toMatchObject({ status: 400 })
    expect(await businessState(pool)).toEqual(afterExternalChange)
  })

  it('binds a receipt to one actor, rejects expiry, and consumes it exactly once', async () => {
    const crossActorPool = await createTestPool(true)
    await installFixture(crossActorPool)
    const crossRuntime = runtimeFor(validWorkbook())
    const crossPreview = await previewFeishuInventory(crossActorPool, actorId, crossRuntime)
    await expect(prepareFeishuInventoryConfirmation(crossActorPool, otherActorId, crossPreview.confirmationToken, crossRuntime))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/过期|已使用/) })
    expect((await crossActorPool.query('select count(*)::int as count from feishu_inventory_source_previews')).rows[0].count).toBe(1)

    const expiredPool = await createTestPool(true)
    await installFixture(expiredPool)
    const expiredRuntime = runtimeFor(validWorkbook())
    const expiredPreview = await previewFeishuInventory(expiredPool, actorId, expiredRuntime)
    await expiredPool.query("update feishu_inventory_source_previews set expires_at = now() - interval '1 minute'")
    await expect(prepareFeishuInventoryConfirmation(expiredPool, actorId, expiredPreview.confirmationToken, expiredRuntime))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/过期|已使用/) })

    const oncePool = await createTestPool(true)
    await installFixture(oncePool)
    const { prepared, runtime } = await previewAndPrepare(oncePool)
    await confirmInTransaction(oncePool, prepared)
    const afterFirstConfirmation = await businessState(oncePool)
    await expect(prepareFeishuInventoryConfirmation(oncePool, actorId, prepared.token, runtime))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/过期|已使用/) })
    expect(await businessState(oncePool)).toEqual(afterFirstConfirmation)
  })

  it('propagates a late failure so the transaction owner can preserve the old data and receipt', async () => {
    const database = await createSnapshotCapableTestPool(true)
    await installFixture(database.pool)
    const { prepared } = await previewAndPrepare(database.pool)
    const before = await businessState(database.pool)
    const rollbackPoint = database.snapshot()
    let reachedLateFailure = false

    await expect(confirmInTransaction(database.pool, prepared, {
      failLate: () => { reachedLateFailure = true },
    })).rejects.toThrow('late settings status fault')
    expect(reachedLateFailure).toBe(true)
    // pg-mem does not implement PostgreSQL rollback; restore the fixture's
    // transaction snapshot to model the rollback owned by the route boundary.
    rollbackPoint.restore()
    expect(await businessState(database.pool)).toEqual(before)
  })
})

const postgresUrl = process.env.STOKA_FEISHU_INVENTORY_TEST_DATABASE_URL
if (postgresUrl) {
  const url = new URL(postgresUrl)
  if (process.env.NODE_ENV !== 'test'
    || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.pathname !== '/stoka_feishu_inventory_test') {
    throw new Error('Feishu inventory PostgreSQL regression requires a dedicated local stoka_feishu_inventory_test database')
  }
}

describe.skipIf(!postgresUrl)('Feishu inventory real PostgreSQL transaction and concurrency barriers', () => {
  const schemaName = `feishu_inventory_${randomUUID().replaceAll('-', '')}`
  let control: Pool
  let pool: Pool

  beforeAll(async () => {
    control = new Pool({ connectionString: postgresUrl })
    await control.query(`create schema "${schemaName}"`)
    pool = new Pool({ connectionString: postgresUrl, options: `-c search_path=${schemaName}` })
  })

  beforeEach(async () => {
    await control.query(`drop schema if exists "${schemaName}" cascade`)
    await control.query(`create schema "${schemaName}"`)
    await pool.query(schemaSql)
    await installFixture(pool)
  })

  afterAll(async () => {
    await pool?.end()
    if (control) {
      await control.query(`drop schema if exists "${schemaName}" cascade`)
      await control.end()
    }
  })

  it('rolls back inventory, arrival snapshot, audits, status, and receipt consumption after a late failure', async () => {
    const { prepared } = await previewAndPrepare(pool)
    const before = await businessState(pool)
    let reachedLateFailure = false

    await expect(confirmInTransaction(pool, prepared, {
      failLate: () => { reachedLateFailure = true },
    })).rejects.toThrow('late settings status fault')

    expect(reachedLateFailure).toBe(true)
    expect(await businessState(pool)).toEqual(before)
    expect((await pool.query('select last_sync_at, last_sync_status, last_snapshot_id from feishu_inventory_settings')).rows)
      .toEqual([{ last_sync_at: null, last_sync_status: null, last_snapshot_id: null }])
  })

  it('serializes concurrent confirmations so exactly one can replace stock and the current arrival snapshot', async () => {
    const runtime = runtimeFor(validWorkbook())
    const firstPreview = await previewFeishuInventory(pool, actorId, runtime)
    const secondPreview = await previewFeishuInventory(pool, actorId, runtime)
    const [first, second] = await Promise.all([
      prepareFeishuInventoryConfirmation(pool, actorId, firstPreview.confirmationToken, runtime),
      prepareFeishuInventoryConfirmation(pool, actorId, secondPreview.confirmationToken, runtime),
    ])

    const outcomes = await Promise.allSettled([
      confirmInTransaction(pool, first),
      confirmInTransaction(pool, second),
    ])

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1)
    expect((await pool.query('select count(*)::int as count from shipment_schedule_snapshots where is_current = true')).rows[0].count).toBe(1)
    expect((await pool.query('select count(*)::int as count from shipment_schedule_snapshots')).rows[0].count).toBe(1)
    expect((await pool.query('select count(*)::int as count from inventory_snapshots')).rows[0].count).toBe(2)
    expect((await pool.query('select count(*)::int as count from feishu_inventory_source_previews')).rows[0].count).toBe(1)
  })
})
