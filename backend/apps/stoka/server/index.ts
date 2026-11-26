import { createApp } from './createApp.js'
import { createPool } from './db/client.js'
import { env } from './env.js'
import { recoverStaleRunningBackups } from './modules/backup/backupService.js'
import { ensurePrivateBackupDirectory } from './modules/backup/privateBackupFile.js'
import { reconcileStokaFolioBindings } from './modules/masterData/coreFolioCatalog.js'

await ensurePrivateBackupDirectory(env.BACKUP_DIR)

const pool = process.env.USE_MEMORY_DB === 'true'
  ? await import('./db/memory.js').then((module) => module.createSeededMemoryPool())
  : createPool()

await recoverStaleRunningBackups(pool)
try {
  const reconciled = await reconcileStokaFolioBindings(pool)
  if (!reconciled.skipped) {
    const removedTotal =
      reconciled.removedDangling.customers +
      reconciled.removedDangling.products +
      reconciled.removedDangling.warehouses
    const createdTotal =
      reconciled.createdBindings.customers +
      reconciled.createdBindings.products +
      reconciled.createdBindings.warehouses
    if (removedTotal > 0 || createdTotal > 0) {
      console.log('Reconciled Stoka Folio source bindings:', JSON.stringify(reconciled))
    }
  }
} catch (error) {
  console.warn('Stoka Folio source binding reconciliation skipped:', error instanceof Error ? error.message : String(error))
}

const app = createApp({ pool, ...(process.env.USE_MEMORY_DB === 'true' ? { useMemorySession: true } : {}) })

const server = app.listen(env.PORT, () => {
  console.log(`Stoka listening on http://127.0.0.1:${env.PORT}`)
})

let shuttingDown = false
async function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  try {
    const stopTasks = app.locals.stopBackgroundTasks as (() => Promise<void>) | undefined
    await stopTasks?.()
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  } catch (error) {
    console.error('Stoka shutdown failed', error)
    process.exitCode = 1
  } finally {
    try {
      if ('end' in pool && typeof pool.end === 'function') {
        await pool.end()
      }
    } catch (error) {
      console.error('Stoka pool close failed', error)
      process.exitCode = 1
    }
  }
}

process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })
