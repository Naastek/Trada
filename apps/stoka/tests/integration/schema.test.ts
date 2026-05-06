// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applySchema } from '../../server/db/migrate'
import { createTestPool } from '../fixtures/testDb'
import journal from '../../drizzle/meta/_journal.json'

describe('schema', () => {
  it('creates all core tables', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    )
    const tableNames = result.rows.map((row) => row.table_name)

    expect(tableNames).toContain('products')
    expect(tableNames).toContain('customers')
    expect(tableNames).toContain('product_customer_bindings')
    expect(tableNames).toContain('customer_dcs')
    expect(tableNames).toContain('customer_dc_warehouse_routes')
    expect(tableNames).toContain('demand_plans')
    expect(tableNames).toContain('inventories')
    expect(tableNames).toContain('inventory_snapshots')
    expect(tableNames).toContain('outbound_logs')
    expect(tableNames).toContain('shipments')
    expect(tableNames).toContain('allocations')
    expect(tableNames).toContain('shortages')
    expect(tableNames).toContain('alerts')
    expect(tableNames).toContain('dc_warehouse_quotas')
    expect(tableNames).toContain('plan_snapshots')
    expect(tableNames).toContain('backup_files')
    expect(tableNames).toContain('restore_jobs')
  })

  it('stores DC-level safety stock ratio', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'customer_dcs'`,
    )

    expect(result.rows.map((row) => row.column_name)).toContain('safety_stock_ratio')
  })

  it('stores DC-level demand split ratio', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'customer_dcs'`,
    )

    expect(result.rows.map((row) => row.column_name)).toContain('demand_split_ratio')
  })

  it('stores demand-level start and end dates', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'demand_plans'`,
    )
    const columns = result.rows.map((row) => row.column_name)

    expect(columns).toContain('demand_start_date')
    expect(columns).toContain('demand_end_date')
    expect(columns).toContain('demand_tier')
    expect(columns).toContain('granularity')
    expect(columns).toContain('supersedes_demand_id')
  })

  it('does not store inventory batch fields', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ column_name: string }>(
	      `select column_name
	       from information_schema.columns
	       where table_schema = 'public' and table_name = 'inventories'`,
	    )

    expect(result.rows.map((row) => row.column_name)).not.toContain('batch_no')
  })

  it('does not keep customer status or current-supply status columns', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name in ('customers', 'product_customer_bindings')`,
    )
    const columnsByTable = new Map<string, string[]>()
    for (const row of result.rows) {
      columnsByTable.set(row.table_name, [...(columnsByTable.get(row.table_name) ?? []), row.column_name])
    }

    expect(columnsByTable.get('customers')).not.toContain('status')
    expect(columnsByTable.get('product_customer_bindings')).not.toContain('status')
  })

  it('tracks and reuses drizzle migrations', async () => {
    const pool = await createTestPool(false)

    await applySchema(pool)

    const result = await pool.query<{ migration_name: string }>(
      `select migration_name from schema_migrations order by migration_name`,
    )
    expect(result.rows.map((row) => row.migration_name)).toEqual(
      journal.entries.map((entry) => `${entry.tag}.sql`).sort(),
    )
  })
})
