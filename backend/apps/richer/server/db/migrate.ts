import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

import { loadRuntimeConfig } from '../runtimeConfig.js'

const config = loadRuntimeConfig()
const pool = new pg.Pool({ connectionString: config.databaseUrl })

try {
  await migrate(drizzle(pool), {
    migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
  })
} finally {
  await pool.end()
}
