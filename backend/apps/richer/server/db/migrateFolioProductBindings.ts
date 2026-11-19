import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { migrateFolioProductBindings, readProductIdentities } from '../folioProductBindingMigration.js'
import { loadRuntimeConfig } from '../runtimeConfig.js'

const [mode, manifestPath, ...extra] = process.argv.slice(2)
if (!manifestPath || extra.length || mode !== '--check' && mode !== '--apply') {
  throw new Error('用法：tsx server/db/migrateFolioProductBindings.ts --check|--apply <产品身份清单.json>')
}
const identities = readProductIdentities(JSON.parse(await readFile(manifestPath, 'utf8')))
const pool = new pg.Pool({ connectionString: loadRuntimeConfig().databaseUrl })

try {
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await migrateFolioProductBindings(client, identities, mode === '--apply')
    await client.query('commit')
    console.log(JSON.stringify(result))
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
} finally {
  await pool.end()
}
