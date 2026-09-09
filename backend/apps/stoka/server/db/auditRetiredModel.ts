import { createPool } from './client.js'
import type { Queryable } from '../shared/types.js'
import { RETIRED_PARAMETER_KEYS } from '../modules/parameters/parameterService.js'

const retiredTables = [
  'demand_plans',
  'historical_sales',
  'outbound_logs',
  'dc_warehouse_quotas',
  'plan_snapshots',
  'inventory_import_templates',
  'inventory_import_previews',
  'shipment_schedule_previews',
  'feishu_inventory_previews',
] as const

const retiredColumnsByTable = {
  shipments: ['inspection_delay_days'],
  feishu_inventory_settings: ['template_id'],
  inventories: [
    'available_qty_ton',
    'allocated_qty_ton',
    'frozen_qty_ton',
    'safety_stock_qty_ton',
    'expiry_date',
  ],
  inventory_snapshots: ['allocated_qty_ton', 'frozen_qty_ton', 'safety_stock_qty_ton'],
  customer_plans: ['planning_buffer_pct', 'total_buffered_qty_ton', 'total_buffer_extra_qty_ton'],
  customer_plan_splits: ['buffered_qty_ton', 'buffered_box_qty', 'buffer_extra_qty_ton'],
} as const

async function tableExists(pool: Queryable, tableName: string) {
  const result = await pool.query<{ exists: boolean }>(
    `select exists (
       select 1
       from information_schema.tables
       where table_schema = 'public' and table_name = $1
     )`,
    [tableName],
  )
  return Boolean(result.rows[0]?.exists)
}

async function columnExists(pool: Queryable, tableName: string, columnName: string) {
  const result = await pool.query<{ exists: boolean }>(
    `select exists (
       select 1
       from information_schema.columns
       where table_schema = 'public' and table_name = $1 and column_name = $2
     )`,
    [tableName, columnName],
  )
  return Boolean(result.rows[0]?.exists)
}

async function main() {
  const pool = createPool()
  try {
    const report: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      retiredTables: {},
      retiredColumns: {},
      retiredParameters: {},
      retirementArchive: { exists: false, rowCount: 0, bySource: [] },
    }

    for (const table of retiredTables) {
      if (!(await tableExists(pool, table))) {
        ;(report.retiredTables as Record<string, unknown>)[table] = { exists: false, rowCount: 0, sampleIds: [] }
        continue
      }
      const idColumn = table.endsWith('_previews') ? 'token_hash' : 'id'
      const count = await pool.query<{ count: string }>(`select count(*)::int as count from ${table}`)
      const samples = await pool.query<{ id: string }>(
        `select ${idColumn} as id from ${table} order by ${idColumn} limit 10`,
      )
      ;(report.retiredTables as Record<string, unknown>)[table] = {
        exists: true,
        rowCount: Number(count.rows[0]?.count ?? 0),
        sampleIds: samples.rows.map((row) => row.id),
      }
    }

    for (const [table, columns] of Object.entries(retiredColumnsByTable)) {
      for (const column of columns) {
        ;(report.retiredColumns as Record<string, unknown>)[`${table}.${column}`] = {
          exists: await columnExists(pool, table, column),
        }
      }
    }

    const parameters = await pool.query<{ key: string; value_json: unknown }>(
      'select key, value_json from parameters where key = any($1)',
      [RETIRED_PARAMETER_KEYS],
    )
    for (const key of RETIRED_PARAMETER_KEYS) {
      const row = parameters.rows.find((item) => item.key === key)
      ;(report.retiredParameters as Record<string, unknown>)[key] = row
        ? { exists: true, value: row.value_json }
        : { exists: false }
    }

    if (await tableExists(pool, 'retired_model_audit')) {
      const count = await pool.query<{ count: string }>(
        'select count(*)::int as count from retired_model_audit',
      )
      const bySource = await pool.query<{ source_table: string; row_count: string }>(
        `select source_table, count(*)::int as row_count
         from retired_model_audit
         group by source_table
         order by source_table`,
      )
      report.retirementArchive = {
        exists: true,
        rowCount: Number(count.rows[0]?.count ?? 0),
        bySource: bySource.rows.map((row) => ({
          sourceTable: row.source_table,
          rowCount: Number(row.row_count),
        })),
      }
    }

    console.log(JSON.stringify(report, null, 2))
  } finally {
    await (pool as unknown as { end: () => Promise<void> }).end()
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
