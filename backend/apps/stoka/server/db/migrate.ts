import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { env } from '../env.js'
import { createPool } from './client.js'
import type { Queryable, TransactionCapable } from '../shared/types.js'

type MigrationJournal = {
  entries: Array<{ idx: number; tag: string }>
}

type SchemaMigrationOptions = {
  maxMigrationIndex?: number
}

const migrationsDir = path.resolve(process.cwd(), 'drizzle')
const migrationTable = 'schema_migrations'
const initialRuntimeTables = [
  'alerts',
  'allocations',
  'backup_files',
  'calculation_runs',
  'coverage_period_cells',
  'customers',
  'customer_plan_split_template_lines',
  'customer_plan_split_templates',
  'customer_plan_splits',
  'customer_plans',
  'inventories',
  'operation_logs',
  'parameters',
  'product_customer_bindings',
  'product_customer_substitutions',
  'products',
  'restore_jobs',
  'shipments',
  'shortages',
  'users',
  'warehouses',
  'warehouse_replenishment_requirements',
]

function splitMigration(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

/**
 * Rewrites explicit `"public".` table qualifiers in Stoka's historical Drizzle
 * migrations to the target Stoka schema (e.g. `"stoka".`) so foreign keys and
 * DDL target the Stoka schema inside the unified Core PostgreSQL database.
 */
export function rewriteStokaMigrationSqlForSchema(sql: string, schema: string): string {
  if (!schema || schema === 'public') return sql
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) {
    throw new Error(`Invalid Stoka DB schema: ${schema}`)
  }
  return sql.replaceAll('"public".', `"${schema}".`)
}

async function readMigrationJournal(): Promise<MigrationJournal> {
  const journalPath = path.join(migrationsDir, 'meta', '_journal.json')
  return JSON.parse(await readFile(journalPath, 'utf8')) as MigrationJournal
}

async function createMigrationTable(pool: Queryable): Promise<void> {
  await pool.query(`
    create table if not exists ${migrationTable} (
      migration_name text primary key,
      applied_at timestamptz not null default now()
    )
  `)
}

async function hasLegacyRuntimeSchema(pool: Queryable): Promise<boolean> {
  const result = await pool.query<{ table_name: string }>(
    `select table_name
     from information_schema.tables
     where table_schema = current_schema() and table_name = any($1)`,
    [initialRuntimeTables],
  )
  return result.rows.length === initialRuntimeTables.length
}

async function markMigrationApplied(pool: Queryable, migrationName: string): Promise<void> {
  await pool.query(
    `insert into ${migrationTable} (migration_name)
     values ($1)
     on conflict (migration_name) do nothing`,
    [migrationName],
  )
}

function isPgMemEffectiveDemandViewLimit(statement: string, error: unknown): boolean {
  return (
    statement.startsWith('CREATE OR REPLACE VIEW "effective_demand"') &&
    error instanceof Error &&
    error.message.includes('pg-mem')
  )
}

function isPgMemPool(pool: Queryable): boolean {
  return (pool as { constructor?: { name?: string } }).constructor?.name === 'MemPg'
}

const retiredInventoryModelKey = 'stoka_inventory_model_v1'
const retiredInventoryParameterKeys = [
  'safety_stock_ratio',
  'planning_buffer_pct',
  'arrival_delay_days',
  'customs_inspection_days',
  'customs_days',
  'ciq_days',
  'port_to_warehouse_days',
  'shipment_delay_warn_days',
  'planning_horizon_days',
  'safety_stock_days',
  'shipment_delay_alert_days',
  'inspection_delay_days',
  'quota_period_granularity',
  'snapshot_retention_days',
  'production_days',
  'ocean_days',
  'use_business_days_for_clearance',
] as const

async function pgMemTableExists(pool: Queryable, tableName: string): Promise<boolean> {
  const result = await pool.query<{ table_name: string }>(
    `select table_name
     from information_schema.tables
     where table_schema = 'public' and table_name = $1`,
    [tableName],
  )
  return result.rows.length > 0
}

async function pgMemColumnExists(
  pool: Queryable,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  const result = await pool.query<{ column_name: string }>(
    `select column_name
     from information_schema.columns
     where table_schema = 'public' and table_name = $1 and column_name = $2`,
    [tableName, columnName],
  )
  return result.rows.length > 0
}

async function archivePgMemRows(
  pool: Queryable,
  sourceTable: string,
  idColumn: string,
  rows?: Record<string, unknown>[],
): Promise<void> {
  if (!(await pgMemTableExists(pool, sourceTable))) return
  const sourceRows = rows ?? (await pool.query<Record<string, unknown>>(
    `select * from "${sourceTable}"`,
  )).rows
  for (const row of sourceRows) {
    await pool.query(
      `insert into retired_model_audit
        (retirement_key, source_table, source_record_id, payload)
       values ($1, $2, $3, $4::jsonb)
       on conflict (retirement_key, source_table, source_record_id) do nothing`,
      [retiredInventoryModelKey, sourceTable, String(row[idColumn]), JSON.stringify(row)],
    )
  }
}

async function applyPgMemRetiredInventoryModelArchive(pool: Queryable): Promise<void> {
  if (await pgMemColumnExists(pool, 'inventories', 'available_qty_ton')) {
    await archivePgMemRows(pool, 'inventories', 'id')
  }
  if (await pgMemColumnExists(pool, 'inventory_snapshots', 'allocated_qty_ton')) {
    await archivePgMemRows(pool, 'inventory_snapshots', 'id')
  }

  if (
    await pgMemTableExists(pool, 'feishu_inventory_settings')
    && await pgMemColumnExists(pool, 'feishu_inventory_settings', 'template_id')
  ) {
    const settings = await pool.query<Record<string, unknown>>(
      'select * from feishu_inventory_settings where template_id is not null',
    )
    for (const row of settings.rows) {
      await pool.query(
        `insert into retired_model_audit
          (retirement_key, source_table, source_record_id, payload)
         values ($1, 'feishu_inventory_settings.template_id', $2, $3::jsonb)
         on conflict (retirement_key, source_table, source_record_id) do nothing`,
        [retiredInventoryModelKey, String(row.id), JSON.stringify(row)],
      )
    }
    if (await pgMemTableExists(pool, 'inventory_import_templates')) {
      const templates = await pool.query<Record<string, unknown>>('select * from inventory_import_templates')
      const templatesById = new Map(templates.rows.map((row) => [String(row.id), row]))
      for (const setting of settings.rows) {
        if (setting.source_rules !== null && setting.source_rules !== undefined) continue
        const template = templatesById.get(String(setting.template_id))
        if (
          !template
          || template.warehouse_column !== 'B'
          || template.quantity_column !== 'C'
          || Number(template.data_start_row) !== 3
          || template.quantity_unit !== 'ton'
        ) continue
        await pool.query(
          'update feishu_inventory_settings set source_rules = $2::jsonb where id = $1',
          [
            setting.id,
            JSON.stringify({
              totalRowPolicy: template.total_row_policy,
              sheetProductMappings: template.sheet_product_mappings,
              ignoredSheetNames: template.ignored_sheet_names,
              warehouseMappings: template.warehouse_mappings,
            }),
          ],
        )
      }
    }
  }

  await archivePgMemRows(pool, 'inventory_import_templates', 'id')
  await archivePgMemRows(pool, 'inventory_import_previews', 'token_hash')
  await archivePgMemRows(pool, 'shipment_schedule_previews', 'token_hash')
  await archivePgMemRows(pool, 'feishu_inventory_previews', 'token_hash')

  if (await pgMemTableExists(pool, 'parameters')) {
    const retired = new Set<string>(retiredInventoryParameterKeys)
    const rows = (await pool.query<Record<string, unknown>>('select * from parameters')).rows
      .filter((row) => retired.has(String(row.key)))
    await archivePgMemRows(pool, 'parameters', 'key', rows)
    for (const key of retiredInventoryParameterKeys) {
      await pool.query('delete from parameters where key = $1', [key])
    }
  }
}

async function applyPgMemRetiredPlanBufferArchive(pool: Queryable): Promise<void> {
  if (await pgMemColumnExists(pool, 'customer_plans', 'planning_buffer_pct')) {
    const rows = (await pool.query<Record<string, unknown>>('select * from customer_plans')).rows
    for (const row of rows) {
      await pool.query(
        `insert into retired_model_audit
          (retirement_key, source_table, source_record_id, payload)
         values ('stoka_plan_buffer_model_v1', 'customer_plans.retired_buffer_fields', $1, $2::jsonb)
         on conflict (retirement_key, source_table, source_record_id) do nothing`,
        [String(row.id), JSON.stringify(row)],
      )
    }
  }
  if (await pgMemColumnExists(pool, 'customer_plan_splits', 'buffered_qty_ton')) {
    const rows = (await pool.query<Record<string, unknown>>('select * from customer_plan_splits')).rows
    for (const row of rows) {
      await pool.query(
        `insert into retired_model_audit
          (retirement_key, source_table, source_record_id, payload)
         values ('stoka_plan_buffer_model_v1', 'customer_plan_splits.retired_buffer_fields', $1, $2::jsonb)
         on conflict (retirement_key, source_table, source_record_id) do nothing`,
        [String(row.id), JSON.stringify(row)],
      )
    }
  }
}

function isPgMemSkippedMigrationStatement(pool: Queryable, statement: string): boolean {
  return isPgMemPool(pool) && statement.includes('@pg-mem-skip')
}

async function rebuildPgMemTable(pool: Queryable, tableName: string, createSql: string): Promise<void> {
  const existing = await pool.query<Record<string, unknown>>(`select * from "${tableName}"`)
  await pool.query(`drop table if exists "${tableName}"`)
  await pool.query(createSql)
  for (const row of existing.rows) {
    const columns = Object.keys(row)
    const values = columns.map((column) => row[column])
    const columnSql = columns.map((column) => `"${column}"`).join(', ')
    const placeholderSql = columns.map((_, index) => `$${index + 1}`).join(', ')
    await pool.query(`insert into "${tableName}" (${columnSql}) values (${placeholderSql})`, values)
  }
}

async function applyPgMemCompatibility(pool: Queryable, isPgMem = isPgMemPool(pool)): Promise<void> {
  if (!isPgMem) return
  await rebuildPgMemTable(pool, 'warehouse_replenishment_requirements', `
    create table "warehouse_replenishment_requirements" (
      "id" text,
      "calculation_run_id" text references "calculation_runs"("id"),
      "plan_model" text not null default 'iso_week_linear',
      "demand_id" text,
      "customer_id" text not null references "customers"("id"),
      "warehouse_id" text not null references "warehouses"("id"),
      "product_id" text not null references "products"("id"),
      "period_start" date not null,
      "period_end" date not null,
      "required_qty_ton" numeric(12,3) not null,
      "reserved_qty_ton" numeric(12,3) not null default 0,
      "shortage_qty_ton" numeric(12,3) not null default 0,
      "source" text not null default 'auto',
      "status" text not null default 'open',
      "created_at" timestamptz not null default now(),
      "updated_at" timestamptz not null default now(),
      unique ("plan_model", "customer_id", "warehouse_id", "product_id", "period_start")
    )
  `)
  await rebuildPgMemTable(pool, 'coverage_period_cells', `
    create table "coverage_period_cells" (
      "id" text,
      "calculation_run_id" text not null references "calculation_runs"("id") on delete cascade,
      "plan_model" text not null default 'iso_week_linear',
      "period_key" text not null,
      "period_label" text not null,
      "period_start" date not null,
      "period_end" date not null,
      "lens" text not null,
      "row_key" text not null,
      "row_label_primary" text not null,
      "row_label_secondary" text not null default '',
      "customer_id" text references "customers"("id"),
      "warehouse_id" text references "warehouses"("id"),
      "product_id" text references "products"("id"),
      "required_qty_ton" numeric(12,3) not null default 0,
      "allocated_qty_ton" numeric(12,3) not null default 0,
      "shortage_qty_ton" numeric(12,3) not null default 0,
      "coverage_percent" numeric(8,1) not null default 0,
      "open_alert_count" integer not null default 0,
      "total_alert_count" integer not null default 0,
      "status" text not null,
      "created_at" timestamptz not null default now(),
      unique ("calculation_run_id", "plan_model", "period_key", "lens", "row_key")
    )
  `)
}

function isTransactionCapable(pool: Queryable): pool is TransactionCapable {
  return 'connect' in pool && typeof (pool as Partial<TransactionCapable>).connect === 'function'
}

export async function applySchema(
  pool: Queryable = createPool(),
  options: SchemaMigrationOptions = {},
): Promise<void> {
  const isPgMem = isPgMemPool(pool)
  if (!isPgMem) {
    const schema = env.STOKA_DB_SCHEMA
    if (schema && schema !== 'public') {
      await pool.query(`create schema if not exists "${schema}"`)
      await pool.query(`set search_path to "${schema}", public`)
    }
    await ensureCoreSchema(pool as unknown as Parameters<typeof ensureCoreSchema>[0])
  }
  await createMigrationTable(pool)
  const journal = await readMigrationJournal()
  const legacySchemaAlreadyPresent = await hasLegacyRuntimeSchema(pool)
  const entries = [...journal.entries]
    .filter((entry) => options.maxMigrationIndex === undefined || entry.idx <= options.maxMigrationIndex)
    .sort((left, right) => left.idx - right.idx)

  for (const entry of entries) {
    const migrationName = `${entry.tag}.sql`
    const applied = await pool.query(`select 1 from ${migrationTable} where migration_name = $1`, [migrationName])
    if (applied.rowCount && applied.rowCount > 0) {
      continue
    }

    if (entry.idx === 0 && legacySchemaAlreadyPresent) {
      await markMigrationApplied(pool, migrationName)
      continue
    }

    const rawMigrationSql = await readFile(path.join(migrationsDir, migrationName), 'utf8')
    const migrationSql = !isPgMem
      ? rewriteStokaMigrationSqlForSchema(rawMigrationSql, env.STOKA_DB_SCHEMA)
      : rawMigrationSql

    const client = isTransactionCapable(pool) ? await pool.connect() : null
    const tx: Queryable = client ?? pool
    let releaseError: unknown = undefined
    try {
      if (!isPgMem) {
        const schema = env.STOKA_DB_SCHEMA
        if (schema && schema !== 'public') {
          await tx.query(`set search_path to "${schema}", public`)
        }
      }
      await tx.query('begin')
      try {
        for (const statement of splitMigration(migrationSql)) {
          if (isPgMem && statement.includes('@pg-mem-retired-inventory-model-archive')) {
            await applyPgMemRetiredInventoryModelArchive(tx)
            continue
          }
          if (isPgMem && statement.includes('@pg-mem-retired-plan-buffer-archive')) {
            await applyPgMemRetiredPlanBufferArchive(tx)
            continue
          }
          if (isPgMemSkippedMigrationStatement(pool, statement)) {
            continue
          }
          try {
            await tx.query(statement)
          } catch (error) {
            // pg-mem does not support the recursive CTE needed by the production
            // effective_demand view. Integration routes expand the same logic in
            // TypeScript, so test schema setup can continue without that view.
            if (isPgMemEffectiveDemandViewLimit(statement, error)) {
              continue
            }
            throw error
          }
        }
        await markMigrationApplied(tx, migrationName)
        await tx.query('commit')
      } catch (error) {
        try {
          await tx.query('rollback')
        } catch (rollbackError) {
          releaseError = rollbackError
        }
        throw error
      }
    } finally {
      client?.release(releaseError)
    }
  }
  await applyPgMemCompatibility(pool, isPgMem)
}

if (import.meta.url === `file://${process.argv[1]}`) {
  applySchema()
    .then(() => {
      console.log('Database migration complete')
      process.exit(0)
    })
    .catch((error) => {
      console.error(error)
      process.exit(1)
    })
}
