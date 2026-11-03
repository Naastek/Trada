import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyDocumentEvidenceBackfill, EvidenceBackfillError, planDocumentEvidenceBackfill } from './documentEvidenceBackfill.js'

const usage = `FormDesk export evidence maintenance (local database operator only).
Default: --database /canonical/absolute/formdesk.sqlite
Apply: add --apply --expect-database-id <sha256> --expect-snapshot <sha256>
  --expect-total <count> --expect-legacy <count> --backup-directory /canonical/absolute/new-private-directory
Use values from a fresh dry-run. The backup directory must not exist.
No environment variables, startup migration, feature-switch change, VACUUM or remote access are used.`

export async function runEvidenceBackfillCli(args: string[]) {
  if (args.length === 1 && args[0] === '--help') return { usage }
  const values = new Map<string, string>()
  const allowed = new Set(['--database', '--expect-database-id', '--expect-snapshot', '--expect-total', '--expect-legacy', '--backup-directory'])
  let apply = false
  for (let index = 0; index < args.length; index++) {
    const flag = args[index]
    if (flag === '--apply' && !apply) { apply = true; continue }
    if (!allowed.has(flag) || values.has(flag) || !args[index + 1] || args[index + 1].startsWith('--')) throw new EvidenceBackfillError('INVALID_ARGUMENTS')
    values.set(flag, args[++index])
  }
  const database = values.get('--database')
  if (!database) throw new EvidenceBackfillError('EXPLICIT_DATABASE_REQUIRED')
  if (!apply) {
    if (values.size !== 1) throw new EvidenceBackfillError('APPLY_ARGUMENTS_REQUIRE_APPLY')
    return planDocumentEvidenceBackfill(database)
  }
  if (values.size !== allowed.size) throw new EvidenceBackfillError('APPLY_REQUIRES_ALL_EXPECTATIONS_AND_BACKUP')
  const count = (flag: string) => {
    const value = values.get(flag)!
    if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new EvidenceBackfillError('INVALID_EXPECTATION')
    return Number(value)
  }
  return applyDocumentEvidenceBackfill(database, {
    databaseId: values.get('--expect-database-id')!, snapshotSha256: values.get('--expect-snapshot')!,
    totalEvidence: count('--expect-total'), legacyEvidence: count('--expect-legacy'),
  }, values.get('--backup-directory')!)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runEvidenceBackfillCli(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2))).catch(error => {
    // Database/JSON errors can contain payload details. The CLI only emits
    // controlled error codes, never evidence, image values or a raw stack.
    console.error(JSON.stringify({ error: error instanceof EvidenceBackfillError ? error.code : 'BACKFILL_FAILED' }))
    process.exitCode = 1
  })
}
