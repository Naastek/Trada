#!/usr/bin/env node
import pg from 'pg'
import { migrateSigningAssetsToCorePg } from '../dist/signingAssets.js'

const args = process.argv.slice(2)
let formdeskSqlitePath
let sealSqlitePath
let sealStorageDir
let databaseUrl = process.env.CORE_DATABASE_URL || process.env.DATABASE_URL
let dryRun = false

for (let i = 0; i < args.length; i++) {
  if (args[i] === '--formdesk-sqlite') formdeskSqlitePath = args[++i]
  else if (args[i] === '--seal-sqlite') sealSqlitePath = args[++i]
  else if (args[i] === '--seal-storage-dir') sealStorageDir = args[++i]
  else if (args[i] === '--database-url') databaseUrl = args[++i]
  else if (args[i] === '--dry-run') dryRun = true
  else {
    console.error(`Unknown argument: ${args[i]}`)
    process.exit(1)
  }
}

if (!databaseUrl || (!formdeskSqlitePath && !sealSqlitePath)) {
  console.error(
    'Usage: node packages/trada-core-db/scripts/migrate-signing-assets.mjs [--seal-sqlite <seal.sqlite> --seal-storage-dir <dir>] [--formdesk-sqlite <formdesk.sqlite>] [--database-url <core-pg-url>] [--dry-run]',
  )
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: databaseUrl })
try {
  const report = await migrateSigningAssetsToCorePg({
    pool,
    formdeskSqlitePath,
    sealSqlitePath,
    sealStorageDir,
    dryRun,
  })
  console.log(JSON.stringify(report, null, 2))
  if (report.sealMissingImageFiles.length > 0) {
    process.exitCode = 2
  }
} finally {
  await pool.end()
}
