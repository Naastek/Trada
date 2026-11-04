#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { parseArgs, runCli } from './delete-auth-user.cli.mjs'
export { pseudonymizedAuthUserId, buildStokaTargetSnapshotSql, buildStokaSummarySql, buildStokaOperationLogScrubSql, buildStokaRetiredModelAuditScrubSql, buildStokaApplySql } from './delete-auth-user.stoka-sql.mjs'
export { buildStokaUserReferenceContractSql, stokaUserReferenceContract, assertStokaUserReferenceContract, assertStokaErasureSummary } from './delete-auth-user.stoka-contract.mjs'
export { expensesTargetFingerprint } from './delete-auth-user.expenses-1.mjs'
export { readExpensesQuarantineJournal } from './delete-auth-user.expenses-2.mjs'
export { backupExpensesBatchFiles, backupSqliteDatabase } from './delete-auth-user.expenses-3.mjs'
export { purgeExpensesSqlite } from './delete-auth-user.expenses-5.mjs'
export { purgePlatformSqlite, freezePlatformAccountForDeletion } from './delete-auth-user.platform.mjs'
export { purgeFormdeskSqlite } from './delete-auth-user.formdesk.mjs'
export { purgeSealSqlite } from './delete-auth-user.seal.mjs'
export { purgeLabelSqlite, purgeCalculatorSqlite, inspectFapiaoRetirementState } from './delete-auth-user.label-calculator.mjs'
export { runStokaPsql } from './delete-auth-user.stoka-runtime.mjs'
export { parseArgs, runCli } from './delete-auth-user.cli.mjs'
export { backupBeforeApply } from './delete-auth-user.backups.mjs'
export { writeAccountErasureCheckpoint, assertAccountErasureIdentityCoverage } from './delete-auth-user.checkpoint.mjs'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const options = parseArgs(process.argv.slice(2))
    const result = runCli(options)
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
