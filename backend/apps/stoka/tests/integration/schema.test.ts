// @vitest-environment node
import { readdir, readFile } from 'node:fs/promises'
import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import { applySchema } from '../../server/db/migrate'
import { schemaSql } from '../../server/db/schemaSql'
import { createTestPool } from '../fixtures/testDb'
import journal from '../../drizzle/meta/_journal.json'

const queryIndexNames = [
  'idx_calculation_runs_created_at_desc',
  'idx_customer_plans_active_start_window',
  'idx_shipments_active_available_date_product_wh',
  'idx_inventories_normal_product_wh',
]

function splitMigration(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

describe('schema', () => {
  it('adds an explicit all-customers preference with a false default', async () => {
    const migration = await readFile(new URL('../../drizzle/0043_last_galactus.sql', import.meta.url), 'utf8')
    expect(splitMigration(migration)).toEqual([
      'ALTER TABLE "user_preferences" ADD COLUMN "default_all_customers" boolean DEFAULT false NOT NULL;',
    ])

    const database = newDb()
    database.public.none(`create table user_preferences (
      user_id text primary key,
      default_customer_id text
    )`)
    for (const statement of splitMigration(migration)) database.public.none(statement)
    database.public.none("insert into user_preferences (user_id, default_customer_id) values ('NEW-USER', null)")
    expect(database.public.one(
      "select user_id, default_customer_id, default_all_customers from user_preferences where user_id = 'NEW-USER'",
    ))
      .toEqual({ user_id: 'NEW-USER', default_customer_id: null, default_all_customers: false })
  })

  it('adds ordered customer workspace metadata without rewriting legacy preferences', async () => {
    const migration = await readFile(new URL('../../drizzle/0044_special_molten_man.sql', import.meta.url), 'utf8')
    expect(migration).toContain(
      'ALTER TABLE "user_default_managed_customers" ADD COLUMN "sort_order" integer DEFAULT 0 NOT NULL;',
    )
    expect(migration).toContain(
      'ALTER TABLE "user_preferences" ADD COLUMN "default_customer_selection_configured" boolean DEFAULT false NOT NULL;',
    )
    const database = newDb({ autoCreateForeignKeyIndices: true })
    database.public.none(`
      create table users (id text primary key);
      create table customers (id text primary key);
      create table user_preferences (
        user_id text primary key references users(id) on delete cascade,
        default_customer_id text references customers(id),
        default_all_customers boolean not null default false
      );
      create table user_default_managed_customers (
        id text primary key,
        user_id text not null references users(id) on delete cascade,
        customer_id text not null references customers(id) on delete cascade,
        unique(user_id, customer_id)
      );
      insert into users values ('LEGACY-USER');
      insert into customers values ('CUST-LEGACY');
      insert into user_preferences values ('LEGACY-USER', 'CUST-LEGACY', false);
      insert into user_default_managed_customers values ('UDMC-LEGACY', 'LEGACY-USER', 'CUST-LEGACY');
    `)
    for (const statement of splitMigration(migration)) database.public.none(statement)

    expect(database.public.one(
      `select default_customer_id, default_all_customers, default_customer_selection_configured
       from user_preferences`,
    )).toEqual({
      default_customer_id: 'CUST-LEGACY',
      default_all_customers: false,
      default_customer_selection_configured: false,
    })
    expect(database.public.one(
      "select customer_id from user_default_managed_customers where user_id = 'LEGACY-USER'",
    )).toEqual({ customer_id: 'CUST-LEGACY' })
    database.public.none(
      `insert into user_responsible_customers (id, user_id, customer_id, sort_order)
       values ('URC-LEGACY', 'LEGACY-USER', 'CUST-LEGACY', 3)`,
    )
    expect(database.public.one(
      "select customer_id, sort_order from user_responsible_customers where user_id = 'LEGACY-USER'",
    )).toEqual({ customer_id: 'CUST-LEGACY', sort_order: 3 })
  })

  it('adds plan amplification with new-column-only checks matching the generated snapshot', async () => {
    const migration = await readFile(new URL('../../drizzle/0042_confused_bastion.sql', import.meta.url), 'utf8')
    const snapshot = JSON.parse(await readFile(new URL('../../drizzle/meta/0042_snapshot.json', import.meta.url), 'utf8'))
    const table = snapshot.tables['public.customer_plans']
    const statements = splitMigration(migration)
    // Existing-table ADD CONSTRAINT is not forward-compatible. These checks only
    // constrain newly introduced columns and must stay inline with their defaults.
    expect(statements).toHaveLength(2)
    for (const statement of statements) {
      expect(statement).toMatch(/^ALTER TABLE "customer_plans" ADD COLUMN /)
      expect(statement).toContain(' DEFAULT ')
      expect(statement).toContain(' NOT NULL CONSTRAINT ')
    }
    for (const constraint of Object.values(table.checkConstraints) as Array<{ name: string; value: string }>) {
      expect(migration).toContain(`CONSTRAINT "${constraint.name}" CHECK (${constraint.value})`)
    }
    expect(Number(table.columns.amplification_pct.default)).toBe(100)
    expect(table.columns.amplification_revision.default).toBe(0)
    const database = newDb()
    database.public.none(`create table customer_plans (id text primary key, total_qty_ton numeric(12,3), planning_buffer_pct numeric(6,2));
      insert into customer_plans values ('LEGACY-PLAN', 16, 120)`)
    for (const statement of statements) database.public.none(statement)
    // pg-mem's old primary-key index retains pre-ALTER row objects; inspect the
    // table scan to verify default backfill instead of that emulator-only cache.
    expect(database.public.one('select * from customer_plans')).toEqual({
      id: 'LEGACY-PLAN', total_qty_ton: 16, planning_buffer_pct: 120, amplification_pct: 100, amplification_revision: 0,
    })
    database.public.none("update customer_plans set amplification_pct=150, amplification_revision=1 where id='LEGACY-PLAN'")
    expect(() => database.public.none("update customer_plans set amplification_pct=99 where id='LEGACY-PLAN'")).toThrow()
    expect(() => database.public.none("update customer_plans set amplification_revision=-1 where id='LEGACY-PLAN'")).toThrow()
  })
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
      'feishu_inventory_settings',
      'inventories',
      'inventory_snapshots',
      'feishu_inventory_source_previews',
      'retired_model_audit',
      'shipments',
      'allocations',
      'shortages',
      'alerts',
      'warehouse_replenishment_requirements',
      'coverage_period_cells',
      'backup_files',
      'restore_jobs',
      'platform_session_reauth_blocks',
    ]))
    expect(tableNames).not.toContain('customer_dcs')
    expect(tableNames).not.toContain('customer_dc_warehouse_routes')
    expect(tableNames).not.toContain('demand_plans')
    expect(tableNames).not.toContain('historical_sales')
    expect(tableNames).not.toContain('outbound_logs')
    expect(tableNames).not.toContain('dc_warehouse_quotas')
    expect(tableNames).not.toContain('plan_snapshots')
    expect(tableNames).not.toContain('inventory_import_templates')
    expect(tableNames).not.toContain('inventory_import_previews')
    expect(tableNames).not.toContain('shipment_schedule_previews')
    expect(tableNames).not.toContain('feishu_inventory_previews')
    expect(tableNames).not.toContain('feishu_bitable_settings')
    expect(tableNames).not.toContain('feishu_bitable_sync_runs')
  })

  it('removes retired inventory fields while keeping source facts and audit storage', async () => {
    const pool = await createTestPool(false)
    const columns = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name in (
           'inventories',
           'inventory_snapshots',
           'customer_plans',
           'customer_plan_splits',
           'retired_model_audit'
         )`,
    )
    const byTable = new Map<string, string[]>()
    for (const row of columns.rows) {
      byTable.set(row.table_name, [...(byTable.get(row.table_name) ?? []), row.column_name])
    }

    expect(byTable.get('inventories')).toEqual(expect.arrayContaining([
      'id',
      'warehouse_id',
      'product_id',
      'on_hand_qty_ton',
      'balance_date',
      'update_source',
      'source_snapshot_id',
    ]))
    expect(byTable.get('inventories')).not.toEqual(expect.arrayContaining([
      'available_qty_ton',
      'allocated_qty_ton',
      'frozen_qty_ton',
      'safety_stock_qty_ton',
      'expiry_date',
    ]))
    expect(byTable.get('inventory_snapshots')).not.toEqual(expect.arrayContaining([
      'allocated_qty_ton',
      'frozen_qty_ton',
      'safety_stock_qty_ton',
    ]))
    expect(byTable.get('customer_plans')).not.toEqual(expect.arrayContaining([
      'planning_buffer_pct',
      'total_buffered_qty_ton',
      'total_buffer_extra_qty_ton',
    ]))
    expect(byTable.get('customer_plan_splits')).not.toEqual(expect.arrayContaining([
      'buffered_qty_ton',
      'buffered_box_qty',
      'buffer_extra_qty_ton',
    ]))
    expect(byTable.get('retired_model_audit')).toEqual(expect.arrayContaining([
      'retirement_key',
      'source_table',
      'source_record_id',
      'payload',
      'archived_at',
    ]))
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
           'user_permission_overrides',
           'user_preferences',
           'user_default_managed_customers',
           'user_responsible_customers'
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
    expect(columnsByTable.get('user_permission_overrides')).toEqual(expect.arrayContaining([
      'id',
      'user_id',
      'permission_key',
      'effect',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('user_preferences')).toEqual(expect.arrayContaining([
      'user_id',
      'default_customer_id',
      'default_all_customers',
      'default_customer_selection_configured',
      'default_plan_model',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('user_default_managed_customers')).toEqual(expect.arrayContaining([
      'id',
      'user_id',
      'customer_id',
      'sort_order',
      'created_at',
      'updated_at',
    ]))
    expect(columnsByTable.get('user_responsible_customers')).toEqual(expect.arrayContaining([
      'id',
      'user_id',
      'customer_id',
      'sort_order',
      'created_at',
      'updated_at',
    ]))
  })

  it('archives retired model values before dropping them and stays safe on repeat', async () => {
    const database = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
    const { Pool } = database.adapters.createPg()
    const pool = new Pool()
    await applySchema(pool, { maxMigrationIndex: 50 })

    await pool.query(`
      insert into users (id, username, display_name, role, password_hash)
      values ('USER-RETIRE', 'retire-user', 'Retire User', 'admin', 'test-only-hash');
      insert into customers (id, customer_code, customer_name)
      values ('CUST-RETIRE', 'CUST-RETIRE', 'Retire Customer');
      insert into products
        (id, product_code, product_name, product_family, box_conversion_rate)
      values ('SKU-RETIRE', 'SKU-RETIRE', 'Retire Product', 'Retire Family', 0.01);
      insert into warehouses
        (id, warehouse_code, warehouse_name, port_name, region)
      values ('WH-RETIRE', 'WH-RETIRE', 'Retire Warehouse', 'Retire Port', 'Retire Region');

      insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton,
         allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, expiry_date,
         balance_date, update_source, source_snapshot_id)
      values
        ('INV-RETIRE', 'WH-RETIRE', 'SKU-RETIRE', 19.5, 11.25, 4.5, 2.25, 1.5,
         '2027-12-31', '2026-09-08', 'feishu_sheets', 'SHEET-SNAPSHOT-1');

      insert into inventory_snapshots
        (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton,
         frozen_qty_ton, safety_stock_qty_ton, balance_date, source,
         source_snapshot_id, operator_id, reason)
      values
        ('INV-SNAPSHOT-RETIRE', 'WH-RETIRE', 'SKU-RETIRE', 19.5, 4.5, 2.25, 1.5,
         '2026-09-08', 'feishu_sheets', 'SHEET-SNAPSHOT-1', 'USER-RETIRE', 'legacy');

      insert into inventory_import_templates
        (id, name, total_row_policy, sheet_product_mappings, warehouse_column,
         quantity_column, data_start_row, quantity_unit, warehouse_mappings,
         ignored_sheet_names, created_by)
      values
        ('TPL-RETIRE', 'Retire Template', 'ignore', '{"Sheet A":"SKU-RETIRE"}'::jsonb,
         'B', 'C', 3, 'ton', '{"WAREHOUSE A":"WH-RETIRE"}'::jsonb, '[]'::jsonb,
         'USER-RETIRE');

      insert into feishu_inventory_settings
        (id, source_url, source_rules, template_id, revision, last_snapshot_id, updated_by)
      values
        ('SETTINGS-LEGACY', 'https://example.test/legacy', null, 'TPL-RETIRE',
         'revision-legacy', 'SHEET-SNAPSHOT-1', 'USER-RETIRE'),
        ('SETTINGS-CURRENT', 'https://example.test/current',
         '{"totalRowPolicy":"include","sheetProductMappings":{"Current":"SKU-RETIRE"},"ignoredSheetNames":[],"warehouseMappings":{"CURRENT":"WH-RETIRE"}}'::jsonb,
         'TPL-RETIRE', 'revision-current', 'SHEET-SNAPSHOT-1', 'USER-RETIRE');

      insert into inventory_import_previews
        (token_hash, actor_id, file_sha256, template_id, template_rule_digest,
         balance_date, expires_at)
      values ('INV-PREVIEW-RETIRE', 'USER-RETIRE', 'file', 'TPL-RETIRE', 'rules',
        '2026-09-08', now() + interval '15 minutes');

      insert into shipment_schedule_previews
        (token_hash, actor_id, file_sha256, template_id, template_rule_digest,
         snapshot_date, schedule_year, expires_at)
      values ('SHIP-PREVIEW-RETIRE', 'USER-RETIRE', 'file', 'TPL-RETIRE', 'rules',
        '2026-09-08', 2026, now() + interval '15 minutes');

      insert into feishu_inventory_previews
        (token_hash, actor_id, settings_revision, credentials_digest, source_sha256,
         source_revision, template_id, template_rule_digest, inventory_digest, expires_at)
      values ('FEISHU-PREVIEW-RETIRE', 'USER-RETIRE', 'revision-legacy', 'credentials',
        'source', 1, 'TPL-RETIRE', 'rules', 'inventory', now() + interval '15 minutes');

      insert into parameters (key, value_json, label, category)
      values
        ('safety_stock_ratio', '17'::jsonb, 'Legacy ratio', 'inventory'),
        ('planning_horizon_days', '120'::jsonb, 'Legacy horizon', 'time'),
        ('demand_consumption_lookback_days', '30'::jsonb, 'Current lookback', 'time');

      insert into customer_plans
        (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton,
         total_box_qty, planning_buffer_pct, total_buffered_qty_ton,
         total_buffer_extra_qty_ton, source, status, created_by)
      values
        ('PLAN-RETIRE', 'CUST-RETIRE', 'SKU-RETIRE', '2026-09-01', '2026-09-30',
         20, 2000, 135, 27, 7, 'feishu', 'active', 'USER-RETIRE');

      insert into customer_plan_splits
        (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton,
         split_box_qty, buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
      values
        ('SPLIT-RETIRE', 'PLAN-RETIRE', 'CUST-RETIRE', 'WH-RETIRE', 'SKU-RETIRE',
         20, 2000, 27, 2700, 7);
    `)

    await applySchema(pool, { maxMigrationIndex: 60 })

    const inventory = await pool.query(
      `select id, warehouse_id, product_id, on_hand_qty_ton, balance_date,
              update_source, source_snapshot_id
       from inventories where id = 'INV-RETIRE'`,
    )
    expect(inventory.rows[0]).toMatchObject({
      id: 'INV-RETIRE',
      warehouse_id: 'WH-RETIRE',
      product_id: 'SKU-RETIRE',
      balance_date: expect.anything(),
      update_source: 'feishu_sheets',
      source_snapshot_id: 'SHEET-SNAPSHOT-1',
    })
    expect(Number(inventory.rows[0]?.on_hand_qty_ton)).toBe(19.5)

    const plan = await pool.query(
      `select id, total_qty_ton, total_box_qty, amplification_pct, amplification_revision
       from customer_plans where id = 'PLAN-RETIRE'`,
    )
    expect(plan.rows[0]).toMatchObject({
      id: 'PLAN-RETIRE',
      amplification_revision: 0,
    })
    expect(Number(plan.rows[0]?.total_qty_ton)).toBe(20)
    expect(Number(plan.rows[0]?.total_box_qty)).toBe(2000)
    expect(Number(plan.rows[0]?.amplification_pct)).toBe(100)

    const split = await pool.query(
      `select id, split_qty_ton, split_box_qty
       from customer_plan_splits where id = 'SPLIT-RETIRE'`,
    )
    expect(Number(split.rows[0]?.split_qty_ton)).toBe(20)
    expect(Number(split.rows[0]?.split_box_qty)).toBe(2000)

    const legacyRules = await pool.query<{ source_rules: Record<string, unknown> }>(
      `select source_rules from feishu_inventory_settings where id = 'SETTINGS-LEGACY'`,
    )
    expect(legacyRules.rows[0]?.source_rules).toMatchObject({
      totalRowPolicy: 'ignore',
      sheetProductMappings: { 'Sheet A': 'SKU-RETIRE' },
      warehouseMappings: { 'WAREHOUSE A': 'WH-RETIRE' },
    })
    const currentRules = await pool.query<{ source_rules: Record<string, unknown> }>(
      `select source_rules from feishu_inventory_settings where id = 'SETTINGS-CURRENT'`,
    )
    expect(currentRules.rows[0]?.source_rules).toMatchObject({
      totalRowPolicy: 'include',
      sheetProductMappings: { Current: 'SKU-RETIRE' },
    })

    const parameters = await pool.query<{ key: string }>('select key from parameters order by key')
    expect(parameters.rows).toEqual([{ key: 'demand_consumption_lookback_days' }])

    const archive = await pool.query<{
      payload: Record<string, unknown>
      source_record_id: string
      source_table: string
    }>(
      `select source_table, source_record_id, payload
       from retired_model_audit
       order by source_table, source_record_id`,
    )
    expect(archive.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source_table: 'inventories',
        source_record_id: 'INV-RETIRE',
        payload: expect.objectContaining({
          allocated_qty_ton: 4.5,
          frozen_qty_ton: 2.25,
          safety_stock_qty_ton: 1.5,
          available_qty_ton: 11.25,
          expiry_date: expect.anything(),
        }),
      }),
      expect.objectContaining({
        source_table: 'customer_plans.retired_buffer_fields',
        source_record_id: 'PLAN-RETIRE',
        payload: expect.objectContaining({
          planning_buffer_pct: 135,
          total_buffered_qty_ton: 27,
          total_buffer_extra_qty_ton: 7,
        }),
      }),
      expect.objectContaining({
        source_table: 'customer_plan_splits.retired_buffer_fields',
        source_record_id: 'SPLIT-RETIRE',
        payload: expect.objectContaining({
          buffered_qty_ton: 27,
          buffered_box_qty: 2700,
          buffer_extra_qty_ton: 7,
        }),
      }),
      expect.objectContaining({
        source_table: 'parameters',
        source_record_id: 'safety_stock_ratio',
        payload: expect.objectContaining({ value_json: 17 }),
      }),
      expect.objectContaining({
        source_table: 'inventory_import_templates',
        source_record_id: 'TPL-RETIRE',
      }),
    ]))

    const tableNames = (await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public'`,
    )).rows.map((row) => row.table_name)
    expect(tableNames).not.toEqual(expect.arrayContaining([
      'inventory_import_templates',
      'inventory_import_previews',
      'shipment_schedule_previews',
      'feishu_inventory_previews',
    ]))

    const archivedCount = archive.rowCount
    await applySchema(pool, { maxMigrationIndex: 60 })
    expect((await pool.query('select 1 from retired_model_audit')).rowCount).toBe(archivedCount)
  })

  it('tracks and reuses drizzle migrations', async () => {
    const pool = await createTestPool(false)

    await applySchema(pool, { maxMigrationIndex: 60 })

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
      'public.user_responsible_customers',
      'public.platform_session_reauth_blocks',
      'public.retired_model_audit',
      'public.feishu_inventory_settings',
      'public.feishu_inventory_source_previews',
    ]))
    expect(Object.keys(snapshot.tables ?? {})).not.toContain('public.feishu_bitable_settings')
    expect(Object.keys(snapshot.tables ?? {})).not.toContain('public.feishu_bitable_sync_runs')
  })

  it('keeps every retained Drizzle snapshot id unique', async () => {
    const metadataDirectory = new URL('../../drizzle/meta/', import.meta.url)
    const snapshotFiles = (await readdir(metadataDirectory))
      .filter((fileName) => /^\d{4}_snapshot\.json$/.test(fileName))
      .sort()
    const snapshots = await Promise.all(snapshotFiles.map(async (fileName) => ({
      fileName,
      snapshot: JSON.parse(await readFile(new URL(fileName, metadataDirectory), 'utf8')) as {
        id?: string
        prevId?: string
      },
    })))
    const ids = snapshots.map(({ fileName, snapshot }) => {
      expect(snapshot.id, `${fileName} must declare an id`).toEqual(expect.any(String))
      return snapshot.id
    })

    expect(new Set(ids).size).toBe(ids.length)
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

  it('adds nullable order arrival dates without relabeling legacy outbound dates', async () => {
    const migration = await readFile(new URL('../../drizzle/0060_order_arrival_date.sql', import.meta.url), 'utf8')
    const database = newDb()
    database.public.none(`
      create table actual_pickups (id text primary key, product_id text, warehouse_id text, status text, outbound_date date not null);
      create index idx_actual_pickups_posted_product_wh_date on actual_pickups (product_id, warehouse_id, outbound_date);
      insert into actual_pickups (id, outbound_date) values ('old', '2026-09-10');
    `)
    for (const statement of splitMigration(migration)) database.public.none(statement)
    database.public.none("insert into actual_pickups (id, arrival_date) values ('new', '2026-09-12')")
    expect(database.public.many('select id, outbound_date is not null as has_outbound, arrival_date is not null as has_arrival from actual_pickups order by id'))
      .toEqual([{ id: 'new', has_outbound: false, has_arrival: true }, { id: 'old', has_outbound: true, has_arrival: false }])
  })

  it('dedupes current inventory buckets before adding the unique current index', async () => {
    const db = newDb({ autoCreateForeignKeyIndices: true })
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await pool.query(`
      create table inventories (
        id text primary key,
        warehouse_id text not null,
        product_id text not null,
        on_hand_qty_ton numeric(12,3) not null default 0,
        available_qty_ton numeric(12,3) not null default 0,
        allocated_qty_ton numeric(12,3) not null default 0,
        frozen_qty_ton numeric(12,3) not null default 0,
        safety_stock_qty_ton numeric(12,3) not null default 0,
        expiry_date date,
        balance_date date,
        update_source text not null default 'manual',
        update_time timestamptz not null,
        status text not null default 'normal',
        created_at timestamptz not null,
        updated_at timestamptz not null
      )
    `)
    await pool.query(
      `insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
         frozen_qty_ton, safety_stock_qty_ton, update_source, update_time, status, created_at, updated_at)
       values
        ('INV-MERGE-OLD', 'WH-DEDUP', 'SKU-DEDUP', 5, 4, 1, 0, 2, 'manual', '2026-06-01T00:00:00Z', 'normal', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z'),
        ('INV-MERGE-KEEP', 'WH-DEDUP', 'SKU-DEDUP', 10, 7, 2, 1, 4, 'manual', '2026-06-02T00:00:00Z', 'normal', '2026-06-02T00:00:00Z', '2026-06-02T00:00:00Z'),
        ('INV-OTHER', 'WH-DEDUP', 'SKU-OTHER', 3, 3, 0, 0, 0, 'manual', '2026-06-01T00:00:00Z', 'normal', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z')`,
    )

    const migrationSql = await readFile(new URL('../../drizzle/0031_current_inventory_unique_bucket.sql', import.meta.url), 'utf8')
    for (const statement of splitMigration(migrationSql)) {
      await pool.query(statement)
    }

    const rows = await pool.query<{
      id: string
      status: string
      on_hand_qty_ton: string
      available_qty_ton: string
      allocated_qty_ton: string
      frozen_qty_ton: string
      safety_stock_qty_ton: string
    }>(
      `select id, status, on_hand_qty_ton, available_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton
       from inventories
       where warehouse_id = 'WH-DEDUP' and product_id = 'SKU-DEDUP'
       order by id`,
    )
    expect(rows.rows.map((row) => ({
      id: row.id,
      status: row.status,
      onHandQtyTon: Number(row.on_hand_qty_ton),
      availableQtyTon: Number(row.available_qty_ton),
      allocatedQtyTon: Number(row.allocated_qty_ton),
      frozenQtyTon: Number(row.frozen_qty_ton),
      safetyStockQtyTon: Number(row.safety_stock_qty_ton),
    }))).toEqual([
      {
        id: 'INV-MERGE-KEEP',
        status: 'normal',
        onHandQtyTon: 15,
        availableQtyTon: 11,
        allocatedQtyTon: 3,
        frozenQtyTon: 1,
        safetyStockQtyTon: 6,
      },
      {
        id: 'INV-MERGE-OLD',
        status: 'deduped',
        onHandQtyTon: 5,
        availableQtyTon: 4,
        allocatedQtyTon: 1,
        frozenQtyTon: 0,
        safetyStockQtyTon: 2,
      },
    ])
    await expect(pool.query(
      `insert into inventories
        (id, warehouse_id, product_id, on_hand_qty_ton, available_qty_ton, allocated_qty_ton,
         frozen_qty_ton, safety_stock_qty_ton, update_time, status, created_at, updated_at)
       values ('INV-DUP-REJECT', 'WH-DEDUP', 'SKU-DEDUP', 1, 1, 0, 0, 0, '2026-06-03T00:00:00Z', 'normal', '2026-06-03T00:00:00Z', '2026-06-03T00:00:00Z')`,
    )).rejects.toThrow()
  })

  it('migrates Feishu credentials to inventory settings and clears mock plans, orders, and calculation cache', async () => {
    const db = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
    db.public.registerFunction({
      name: 'now',
      returns: 'timestamptz' as never,
      implementation: () => new Date(),
    })
    const { Pool } = db.adapters.createPg()
    const pool = new Pool()
    await applySchema(pool, { maxMigrationIndex: 60 })
    await pool.query(`insert into users (id, username, display_name, role, password_hash) values ('U1', 'u1', 'U1', 'admin', 'hash')`)
    await pool.query(`insert into customers (id, customer_code, customer_name) values ('C1', 'C1', 'C1')`)
    await pool.query(`insert into products (id, product_code, product_name, product_family, box_conversion_rate) values ('P1', 'P1', 'P1', 'F1', 62.5)`)
    await pool.query(`insert into warehouses (id, warehouse_code, warehouse_name, port_name, region) values ('W1', 'W1', 'W1', 'W1', 'R1')`)
    await pool.query(`insert into feishu_bitable_settings (id, app_id, app_secret) values ('default', 'cli_migrated', 'sec_migrated')`)
    await pool.query(`insert into customer_plans (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty, feishu_record_id) values ('PLAN-MOCK', 'C1', 'P1', '2026-09-01', '2026-09-30', 10, 625, 'rec-1')`)
    await pool.query(`insert into customer_plan_splits (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty) values ('SPLIT-MOCK', 'PLAN-MOCK', 'C1', 'W1', 'P1', 10, 625)`)
    await pool.query(`insert into actual_pickups (id, customer_id, warehouse_id, product_id, arrival_date, qty_ton, box_qty, feishu_record_id) values ('ORDER-MOCK', 'C1', 'W1', 'P1', '2026-09-10', 5, 312, 'rec-2')`)
    await pool.query(`insert into calculation_runs (id) values ('RUN-MOCK')`)
    await pool.query(`insert into coverage_period_cells (id, calculation_run_id, period_key, period_label, period_start, period_end, lens, row_key, row_label_primary, status) values ('CELL-MOCK', 'RUN-MOCK', '2026-W37', 'W37', '2026-09-07', '2026-09-13', 'matrix', 'ROW-1', 'Row 1', 'ok')`)

    await applySchema(pool)

    const invSettings = await pool.query<{ app_id: string | null; app_secret: string | null }>(
      `select app_id, app_secret from feishu_inventory_settings where id = 'default'`,
    )
    expect(invSettings.rows[0]).toEqual({ app_id: 'cli_migrated', app_secret: 'sec_migrated' })
    expect((await pool.query('select count(*)::int as count from customer_plans')).rows[0]?.count).toBe(0)
    expect((await pool.query('select count(*)::int as count from customer_plan_splits')).rows[0]?.count).toBe(0)
    expect((await pool.query('select count(*)::int as count from actual_pickups')).rows[0]?.count).toBe(0)
    expect((await pool.query('select count(*)::int as count from calculation_runs')).rows[0]?.count).toBe(0)
    expect((await pool.query('select count(*)::int as count from coverage_period_cells')).rows[0]?.count).toBe(0)
  })
})
