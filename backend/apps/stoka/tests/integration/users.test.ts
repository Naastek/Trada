// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import request from 'supertest'
import { describe, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

describe('users', () => {
  it('retires local account lifecycle APIs for every Stoka role', async () => {
    const { app } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)

    await admin.get('/api/users').expect(404, { message: '接口不存在' })
    await admin
      .post('/api/users')
      .send({ username: 'blocked', displayName: 'Blocked', role: 'planner', password: 'Blocked123!' })
      .expect(404, { message: '接口不存在' })
    await admin
      .put('/api/users/USER-JESSIE')
      .send({ username: 'jessie.ops', displayName: 'Jessie Ops', role: 'dashboard_viewer', status: 'active' })
      .expect(404, { message: '接口不存在' })
    await admin.put('/api/users/USER-JESSIE/password').send({ password: 'NewJessie123!' }).expect(404, { message: '接口不存在' })
    await admin.delete('/api/users/USER-JESSIE').expect(404, { message: '接口不存在' })

    const nonAdmin = request.agent(app)
    await nonAdmin.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    await nonAdmin.get('/api/users').expect(404, { message: '接口不存在' })
  })

  it('returns 404 for retired local account lifecycle APIs without authentication', async () => {
    const { app } = await createSeededTestApp()

    await request(app).get('/api/users').expect(404, { message: '接口不存在' })
  })

  it('retires local account lifecycle APIs in required PassAuth mode', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const server = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'stoka',
        username: 'junyu',
      }),
    }))
    const cookie = 'passauth_test=allowed-session'

    await request(server).get('/api/users').set('Cookie', cookie).expect(404, { message: '接口不存在' })
    await request(server)
      .post('/api/users')
      .set('Cookie', cookie)
      .send({ username: 'blocked', displayName: 'Blocked', role: 'planner', password: 'Blocked123!' })
      .expect(404, { message: '接口不存在' })
    await request(server)
      .put('/api/users/USER-JESSIE/password')
      .set('Cookie', cookie)
      .send({ password: 'Blocked123!' })
      .expect(404, { message: '接口不存在' })
  })

  it('does not call the PassAuth verifier for retired local account lifecycle APIs', async () => {
    const pool = await createTestPool(true)
    const server = await createListeningTestServer(createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('verifier did not implement this operation'), { status: 501 })
      },
    }))

    await request(server).get('/api/users').set('Cookie', 'passauth_test=allowed-session').expect(404, { message: '接口不存在' })
  })
})
