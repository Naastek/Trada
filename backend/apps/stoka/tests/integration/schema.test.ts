// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { applySchema } from '../../server/db/migrate'
import { schemaSql } from '../../server/db/schemaSql'
import { createTestPool } from '../fixtures/testDb'
import journal from '../../drizzle/meta/_journal.json'

const queryIndexNames = [
  'idx_calculation_runs_created_at_desc',
  'idx_customer_plans_active_start_window',
  'idx_actual_pickups_posted_product_wh_date',
  'idx_shipments_active_available_date_product_wh',
  'idx_inventories_normal_product_wh',
]

describe('schema', () => {
  it('creates warehouse-first core tables and removes the old customer DC model', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    )
    const tableNames = result.rows.map((row) => row.table_name)

    expect(tableNames).toEqual(expect.arrayContaining([
      'products',
      'customers',
      'product_customer_bindings',
      'product_customer_substitutions',
      'warehouses',
      'customer_plans',
      'customer_plan_splits',
      'customer_plan_split_templates',
      'customer_plan_split_template_lines',
      'actual_pickups',
      'inventories',
      'inventory_snapshots',
      'shipments',
      'allocations',
      'shortages',
      'alerts',
      'warehouse_replenishment_requirements',
      'coverage_period_cells',
      'backup_files',
      'restore_jobs',
    ]))
    expect(tableNames).not.toContain('customer_dcs')
    expect(tableNames).not.toContain('customer_dc_warehouse_routes')
    expect(tableNames).not.toContain('demand_plans')
    expect(tableNames).not.toContain('historical_sales')
    expect(tableNames).not.toContain('outbound_logs')
    expect(tableNames).not.toContain('dc_warehouse_quotas')
    expect(tableNames).not.toContain('plan_snapshots')
  })

  it('stores customer plans and generated results by warehouse instead of DC', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name in (
           'customer_plan_splits',
           'actual_pickups',
           'allocations',
           'shortages',
           'alerts',
           'warehouse_replenishment_requirements',
           'coverage_period_cells'
         )`,
    )
    const columnsByTable = new Map<string, string[]>()
    for (const row of result.rows) {
      columnsByTable.set(row.table_name, [...(columnsByTable.get(row.table_name) ?? []), row.column_name])
    }

    for (const table of [
      'customer_plan_splits',
      'actual_pickups',
      'allocations',
      'shortages',
      'alerts',
      'warehouse_replenishment_requirements',
      'coverage_period_cells',
    ]) {
      expect(columnsByTable.get(table)).not.toContain('dc_id')
    }
    expect(columnsByTable.get('customer_plan_splits')).toContain('warehouse_id')
    expect(columnsByTable.get('actual_pickups')).toContain('warehouse_id')
    expect(columnsByTable.get('shortages')).toContain('warehouse_id')
    expect(columnsByTable.get('alerts')).toContain('warehouse_id')
    expect(columnsByTable.get('warehouse_replenishment_requirements')).toContain('warehouse_id')
  })

  it('retires old demand, shipment and inventory compatibility fields', async () => {
    const pool = await createTestPool(false)
    const oldDemandTables = await pool.query<{ table_name: string }>(
      `select table_name
       from information_schema.tables
       where table_schema = 'public'
         and table_name in ('demand_plans', 'historical_sales', 'outbound_logs')`,
    )
    expect(oldDemandTables.rows).toEqual([])

    const shipmentColumns = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'shipments'`,
    )
    const inventoryColumns = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'inventories'`,
    )
    const inventorySnapshotColumns = await pool.query<{ column_name: string }>(
      `select column_name
       from information_schema.columns
       where table_schema = 'public' and table_name = 'inventory_snapshots'`,
    )

    expect(shipmentColumns.rows.map((row) => row.column_name)).not.toContain('inspection_delay_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).not.toContain('production_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).not.toContain('ocean_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).not.toContain('vessel_code')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('ciq_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('arrival_delay_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('customs_inspection_days')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('expected_customs_inspection_complete_date')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('inventory_reminder_notified_at')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('inventory_reminder_notified_by')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('inventory_entered_at')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('inventory_entered_by')
    expect(shipmentColumns.rows.map((row) => row.column_name)).toContain('inventory_entry_snapshot_id')
    expect(inventoryColumns.rows.map((row) => row.column_name)).not.toContain('batch_no')
    expect(inventorySnapshotColumns.rows.map((row) => row.column_name)).toContain('operator_id')
    expect(inventorySnapshotColumns.rows.map((row) => row.column_name)).toContain('reason')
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

  it('stores customer-scoped directed substitution settings and Stoka-local customer scope schema', async () => {
    const pool = await createTestPool(false)
    const result = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name in (
           'products',
           'product_customer_bindings',
           'product_customer_substitutions',
           'user_customer_scopes',
           'user_preferences'
         )`,
    )
    const columnsByTable = new Map<string, string[]>()
    for (const row of result.rows) {
      columnsByTable.set(row.table_name, [...(columnsByTable.get(row.table_name) ?? []), row.column_name])
    }

    expect(columnsByTable.get('products')).not.toContain('is_substitutable')
    expect(columnsByTable.get('product_customer_bindings')).not.toContain('is_substitutable')
    expect(columnsByTable.get('product_customer_bindings')).not.toContain('substitution_priority')
    expect(columnsByTable.get('product_customer_bindings')).toEqual(expect.arrayContaining([
      'id',
      'customer_id',
      'product_id',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('product_customer_substitutions')).toEqual(expect.arrayContaining([
      'id',
      'customer_id',
      'product_id',
      'substitute_product_id',
      'substitution_priority',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('user_customer_scopes')).toEqual(expect.arrayContaining([
      'id',
      'user_id',
      'customer_id',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('user_preferences')).toEqual(expect.arrayContaining([
      'user_id',
      'default_customer_id',
      'default_plan_model',
      'created_at',
      'updated_at',
    ]))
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

  it('keeps a current drizzle snapshot for the latest migration journal entry', async () => {
    const latestJournalEntry = journal.entries.at(-1)

    if (!latestJournalEntry) {
      throw new Error('Drizzle journal has no entries')
    }

    const snapshotIndex = String(latestJournalEntry.idx).padStart(4, '0')
    const snapshot = JSON.parse(
      await readFile(new URL(`../../drizzle/meta/${snapshotIndex}_snapshot.json`, import.meta.url), 'utf8'),
    ) as { dialect?: string; tables?: Record<string, unknown> }

    expect(snapshot.dialect).toBe('postgresql')
    expect(Object.keys(snapshot.tables ?? {})).toEqual(expect.arrayContaining([
      'public.actual_pickups',
      'public.coverage_period_cells',
      'public.user_default_managed_customers',
    ]))
  })

  it('records the stale unique constraint cleanup migration', async () => {
    const pool = await createTestPool(false)

    const result = await pool.query<{ migration_name: string }>(
      `select migration_name
       from schema_migrations
       where migration_name = '0028_drop_stale_unique_constraints.sql'`,
    )

    expect(result.rows).toEqual([{ migration_name: '0028_drop_stale_unique_constraints.sql' }])
  })

  it('declares query indexes for calculation and supply-demand hot paths', async () => {
    const migrationSql = await readFile(new URL('../../drizzle/0020_query_indexes.sql', import.meta.url), 'utf8')

    for (const indexName of queryIndexNames) {
      expect(schemaSql).toContain(`CREATE INDEX IF NOT EXISTS ${indexName}`)
      expect(migrationSql).toContain(`CREATE INDEX IF NOT EXISTS ${indexName}`)
    }
  })
})
