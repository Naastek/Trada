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
