import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PactaBackfillError, runPactaExportBackfill } from './pactaExportBackfill.js'

const usage = `FormDesk -> Pacta recent export backfill tool (local operator only).
Dry-run: --database /canonical/absolute/formdesk.sqlite [--core-database-url postgres://...] [--days 90 | --since 2026-01-01 | --all] [--limit 100]
Apply:   add --apply (requires --core-database-url or CORE_DATABASE_URL env).
Idempotent across repeated runs; never mutates SQLite or Core PostgreSQL during dry-run.`

export async function runPactaBackfillCli(args: string[]) {
  if (args.length === 1 && args[0] === '--help') return { usage }

  const values = new Map<string, string>()
  const valueFlags = new Set(['--database', '--core-database-url', '--days', '--since', '--limit'])
  let apply = false
  let all = false

  for (let i = 0; i < args.length; i++) {
    const flag = args[i]!
    if (flag === '--apply' && !apply) {
      apply = true
      continue
    }
    if (flag === '--all' && !all) {
      all = true
      continue
    }
    if (!valueFlags.has(flag) || values.has(flag) || !args[i + 1] || args[i + 1]!.startsWith('--')) {
      throw new PactaBackfillError('INVALID_ARGUMENTS')
    }
    values.set(flag, args[++i]!)
  }

  const databasePath = values.get('--database')
  if (!databasePath) {
    throw new PactaBackfillError('EXPLICIT_DATABASE_REQUIRED')
  }
  if (all && (values.has('--days') || values.has('--since'))) {
    throw new PactaBackfillError('CONFLICTING_TIME_WINDOW_FLAGS')
  }
  if (values.has('--days') && values.has('--since')) {
    throw new PactaBackfillError('CONFLICTING_TIME_WINDOW_FLAGS')
  }

  const daysRaw = values.get('--days')
  const days = daysRaw !== undefined ? Number(daysRaw) : undefined
  const limitRaw = values.get('--limit')
  const limit = limitRaw !== undefined ? Number(limitRaw) : undefined
  const coreDatabaseUrl = values.get('--core-database-url') ?? process.env.CORE_DATABASE_URL

  return runPactaExportBackfill({
    databasePath,
    coreDatabaseUrl: coreDatabaseUrl?.trim() || undefined,
    since: values.get('--since'),
    days,
    all,
    apply,
    limit,
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runPactaBackfillCli(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => {
      console.error(
        JSON.stringify({
          error: error instanceof PactaBackfillError ? error.code : 'PACTA_BACKFILL_FAILED',
        }),
      )
      process.exitCode = 1
    })
}
