import { createApp } from './createApp.js'
import { createPool } from './db/client.js'
import { env } from './env.js'
import { recoverStaleRunningBackups } from './modules/backup/backupService.js'
import { ensurePrivateBackupDirectory } from './modules/backup/privateBackupFile.js'

await ensurePrivateBackupDirectory(env.BACKUP_DIR)

const pool = process.env.USE_MEMORY_DB === 'true'
  ? await import('./db/memory.js').then((module) => module.createSeededMemoryPool())
  : createPool()

await recoverStaleRunningBackups(pool)

const app = createApp({ pool, ...(process.env.USE_MEMORY_DB === 'true' ? { useMemorySession: true } : {}) })

app.listen(env.PORT, () => {
  console.log(`Stoka listening on http://127.0.0.1:${env.PORT}`)
})
