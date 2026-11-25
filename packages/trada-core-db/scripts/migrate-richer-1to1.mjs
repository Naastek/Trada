#!/usr/bin/env node
import pg from 'pg'
import { runRicherContractSimplification } from '../dist/richerContractSimplification.js'

const args = process.argv.slice(2)
let databaseUrl = process.env.DATABASE_URL
let dryRun = false
let actorAuthUserId = 'system:migration-1to1'

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--database-url') databaseUrl = args[++i]
  else if (args[i] === '--actor') actorAuthUserId = args[++i]
  else if (args[i] === '--dry-run') dryRun = true
  else {
    console.error(`Unknown argument: ${args[i]}`)
    process.exit(1)
  }
}

if (!databaseUrl) {
  console.error(
    'Usage: node packages/trada-core-db/scripts/migrate-richer-1to1.mjs --database-url <pg-url> [--dry-run] [--actor <user-id>]',
  )
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const report = await runRicherContractSimplification({
    pool,
    dryRun,
    actorAuthUserId,
  })
  console.log(JSON.stringify(report, null, 2))
} finally {
  await pool.end()
}
