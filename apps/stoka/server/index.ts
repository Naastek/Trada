import { createApp } from './createApp.js'
import { env } from './env.js'

const pool = process.env.USE_MEMORY_DB === 'true'
  ? await import('./db/memory.js').then((module) => module.createSeededMemoryPool())
  : undefined

const app = createApp(pool ? { pool, useMemorySession: true } : undefined)

app.listen(env.PORT, () => {
  console.log(`Stoka listening on http://127.0.0.1:${env.PORT}`)
})
