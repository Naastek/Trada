import { createPool } from './client.js'
import type { Queryable } from '../shared/types.js'

const retiredTables = [
  'demand_plans',
  'historical_sales',
  'outbound_logs',
  'dc_warehouse_quotas',
  'plan_snapshots',
] as const

const retiredShipmentColumns = ['inspection_delay_days'] as const
const retiredParameterKeys = ['inspection_delay_days', 'quota_period_granularity', 'snapshot_retention_days'] as const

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
    }

    for (const table of retiredTables) {
      if (!(await tableExists(pool, table))) {
        ;(report.retiredTables as Record<string, unknown>)[table] = { exists: false, rowCount: 0, sampleIds: [] }
        continue
      }
      const count = await pool.query<{ count: string }>(`select count(*)::int as count from ${table}`)
      const samples = await pool.query<{ id: string }>(`select id from ${table} order by id limit 10`)
      ;(report.retiredTables as Record<string, unknown>)[table] = {
        exists: true,
        rowCount: Number(count.rows[0]?.count ?? 0),
        sampleIds: samples.rows.map((row) => row.id),
      }
    }

    for (const column of retiredShipmentColumns) {
      ;(report.retiredColumns as Record<string, unknown>)[`shipments.${column}`] = {
        exists: await columnExists(pool, 'shipments', column),
      }
    }

    const parameters = await pool.query<{ key: string; value_json: unknown }>(
      'select key, value_json from parameters where key = any($1)',
      [retiredParameterKeys],
    )
    for (const key of retiredParameterKeys) {
      const row = parameters.rows.find((item) => item.key === key)
      ;(report.retiredParameters as Record<string, unknown>)[key] = row
        ? { exists: true, value: row.value_json }
        : { exists: false }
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
