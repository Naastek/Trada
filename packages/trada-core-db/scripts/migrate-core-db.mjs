#!/usr/bin/env node
import pg from 'pg'
import { runCoreDbMigration } from '../dist/migration.js'

const args = process.argv.slice(2)
let sqlitePath
let databaseUrl = process.env.DATABASE_URL
let dryRun = false

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--sqlite') sqlitePath = args[++i]
  else if (args[i] === '--database-url') databaseUrl = args[++i]
  else if (args[i] === '--dry-run') dryRun = true
  else {
    console.error(`Unknown argument: ${args[i]}`)
    process.exit(1)
  }
}

if (!databaseUrl) {
  console.error('Usage: node packages/trada-core-db/scripts/migrate-core-db.mjs --database-url <pg-url> [--sqlite <folio.sqlite>] [--dry-run]')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const report = await runCoreDbMigration({
    folioSqlitePath: sqlitePath,
    pool,
    dryRun,
  })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await pool.end()
}
