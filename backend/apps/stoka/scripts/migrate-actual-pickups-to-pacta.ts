import { createPool } from '../server/db/client.js'
import { migrateStokaActualPickupsToPacta } from '../server/modules/actualPickup/migrateLegacyPickupsToPacta.js'

const dryRun = process.argv.includes('--dry-run')
const pool = createPool()

try {
  const summary = await migrateStokaActualPickupsToPacta(pool, { dryRun })
  console.log(JSON.stringify(summary, null, 2))
} finally {
  await pool.end()
}
