import path from 'node:path'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

import { loadRuntimeConfig } from '../runtimeConfig.js'

const config = loadRuntimeConfig()
const pool = new pg.Pool({ connectionString: config.databaseUrl })

try {
  await migrate(drizzle(pool), {
    migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
  })
} finally {
  await pool.end()
}
