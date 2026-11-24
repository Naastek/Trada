#!/usr/bin/env node
import pg from 'pg'
import { runCoreDbMigration } from '../dist/migration.js'

const args = process.argv.slice(2)
let sqlitePath
let databaseUrl = process.env.DATABASE_URL
let stokaSourceUrl = process.env.STOKA_SOURCE_DATABASE_URL
let stokaTargetSchema = process.env.STOKA_DB_SCHEMA || 'stoka'
let dryRun = false

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--sqlite') sqlitePath = args[++i]
  else if (args[i] === '--database-url') databaseUrl = args[++i]
  else if (args[i] === '--stoka-source-url') stokaSourceUrl = args[++i]
  else if (args[i] === '--stoka-target-schema') stokaTargetSchema = args[++i]
  else if (args[i] === '--dry-run') dryRun = true
  else {
    console.error(`Unknown argument: ${args[i]}`)
    process.exit(1)
  }
}

if (!databaseUrl) {
  console.error(
    'Usage: node packages/trada-core-db/scripts/migrate-core-db.mjs --database-url <pg-url> [--sqlite <folio.sqlite>] [--stoka-source-url <stoka-pg-url>] [--stoka-target-schema stoka] [--dry-run]',
  )
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
const stokaSourcePool = stokaSourceUrl ? new pg.Pool({ connectionString: stokaSourceUrl }) : undefined
try {
  const report = await runCoreDbMigration({
    folioSqlitePath: sqlitePath,
    pool,
    stokaSourcePool,
    stokaTargetSchema,
    dryRun,
  })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await stokaSourcePool?.end().catch(() => {})
  await pool.end()
}
