// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp.js'
import { createListeningTestServer } from '../fixtures/testApp.js'
import { createTestPool } from '../fixtures/testDb.js'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials.js'

async function login(app: Parameters<typeof request.agent>[0], username: string, password: string) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

describe('retired Feishu inventory sync & mapping endpoints', () => {
  it('returns 410 WEB_MATRIX_ONLY on manual sync, inventory settings, and warehouse mapping routes', async () => {
    const pool = await createTestPool(true)
    const app = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      runtimeEnvironment: 'test',
    }))
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)

    for (const [method, path] of [
      ['post', '/api/feishu-sync/manual'],
      ['get', '/api/feishu-inventory/settings'],
      ['put', '/api/feishu-inventory/settings'],
      ['put', '/api/feishu-inventory/connection'],
      ['post', '/api/feishu-inventory/preview'],
      ['post', '/api/feishu-inventory/confirm'],
      ['get', '/api/warehouses/WH-001/feishu-mappings/inventory'],
      ['put', '/api/warehouses/WH-001/feishu-mappings/inventory'],
    ] as const) {
      const response = await admin[method](path)
      expect(response.status, `${method} ${path}`).toBe(410)
      expect(response.body.code, `${method} ${path}`).toBe('WEB_MATRIX_ONLY')
    }
  })
})
