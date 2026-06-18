import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createPool } from './client.js'
import type { Queryable } from '../shared/types.js'

type MigrationJournal = {
  entries: Array<{ idx: number; tag: string }>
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
     where table_schema = 'public' and table_name = any($1)`,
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

async function applyPgMemCompatibility(pool: Queryable): Promise<void> {
  if (!isPgMemPool(pool)) return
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

export async function applySchema(pool: Queryable = createPool()): Promise<void> {
  await createMigrationTable(pool)
  const journal = await readMigrationJournal()
  const legacySchemaAlreadyPresent = await hasLegacyRuntimeSchema(pool)

  for (const entry of [...journal.entries].sort((left, right) => left.idx - right.idx)) {
    const migrationName = `${entry.tag}.sql`
    const applied = await pool.query(`select 1 from ${migrationTable} where migration_name = $1`, [migrationName])
    if (applied.rowCount && applied.rowCount > 0) {
      continue
    }

    if (entry.idx === 0 && legacySchemaAlreadyPresent) {
      await markMigrationApplied(pool, migrationName)
      continue
    }

    const migrationSql = await readFile(path.join(migrationsDir, migrationName), 'utf8')
    await pool.query('begin')
    try {
      for (const statement of splitMigration(migrationSql)) {
        if (isPgMemSkippedMigrationStatement(pool, statement)) {
          continue
        }
        try {
          await pool.query(statement)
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
      await markMigrationApplied(pool, migrationName)
      await pool.query('commit')
    } catch (error) {
      await pool.query('rollback')
      throw error
    }
  }
  await applyPgMemCompatibility(pool)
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
