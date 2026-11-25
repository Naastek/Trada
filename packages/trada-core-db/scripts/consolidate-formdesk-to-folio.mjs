#!/usr/bin/env node
import pg from 'pg'
import { consolidateFormdeskToFolio } from '../dist/formdeskConsolidation.js'

const args = process.argv.slice(2)
let formdeskSqlitePath
let databaseUrl = process.env.CORE_DATABASE_URL || process.env.DATABASE_URL
let dryRun = false
let alignSqlite
let actorAuthUserId = 'system:formdesk-consolidation'

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--formdesk-sqlite') formdeskSqlitePath = args[++i]
  else if (args[i] === '--database-url') databaseUrl = args[++i]
  else if (args[i] === '--dry-run') dryRun = true
  else if (args[i] === '--align-sqlite') alignSqlite = true
  else if (args[i] === '--no-align-sqlite') alignSqlite = false
  else if (args[i] === '--actor') actorAuthUserId = args[++i]
  else {
    console.error(`Unknown argument: ${args[i]}`)
    process.exit(1)
  }
}

if (!formdeskSqlitePath || !databaseUrl) {
  console.error(
    'Usage: node packages/trada-core-db/scripts/consolidate-formdesk-to-folio.mjs --formdesk-sqlite <formdesk.sqlite> --database-url <core-pg-url> [--dry-run] [--align-sqlite|--no-align-sqlite] [--actor <authUserId>]',
  )
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const report = await consolidateFormdeskToFolio({
    formdeskSqlitePath,
    pool,
    dryRun,
    ...(alignSqlite !== undefined ? { alignSqlite } : {}),
    actorAuthUserId,
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.conflicts.length > 0) {
    process.exitCode = 2
  }
} finally {
  await pool.end()
}
