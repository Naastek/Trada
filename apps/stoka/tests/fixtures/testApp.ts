import { createApp } from '../../server/createApp'
import { createTestPool } from './testDb'

export async function createSeededTestApp() {
  const pool = await createTestPool(true)
  const app = createApp({ pool, useMemorySession: true })
  return { app, pool }
}
