// @vitest-environment node
import request from 'supertest'
import { describe, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { createSeededTestApp } from '../fixtures/testApp'
import { createTestPool } from '../fixtures/testDb'

describe('users', () => {
  it('disables local account lifecycle APIs for every Stoka role', async () => {
    const { app } = await createSeededTestApp()
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)

    await admin.get('/api/users').expect(410)
    await admin
      .post('/api/users')
      .send({ username: 'blocked', displayName: 'Blocked', role: 'planner', password: 'Blocked123!' })
      .expect(410)
    await admin
      .put('/api/users/USER-JESSIE')
      .send({ username: 'jessie.ops', displayName: 'Jessie Ops', role: 'dashboard_viewer', status: 'active' })
      .expect(410)
    await admin.put('/api/users/USER-JESSIE/password').send({ password: 'NewJessie123!' }).expect(410)
    await admin.delete('/api/users/USER-JESSIE').expect(410)

    const nonAdmin = request.agent(app)
    await nonAdmin.post('/api/auth/login').send({ username: 'jessie', password: 'hwscjessie123321@#' }).expect(200)
    await nonAdmin.get('/api/users').expect(410)
  })

  it('requires authentication before returning the Stoka account migration boundary', async () => {
    const { app } = await createSeededTestApp()

    await request(app).get('/api/users').expect(401)
  })

  it('disables local account lifecycle APIs in required PassAuth mode', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const app = createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'stoka',
        username: 'junyu',
      }),
    })
    const cookie = 'passauth_test=allowed-session'

    await request(app).get('/api/users').set('Cookie', cookie).expect(410)
    await request(app)
      .post('/api/users')
      .set('Cookie', cookie)
      .send({ username: 'blocked', displayName: 'Blocked', role: 'planner', password: 'Blocked123!' })
      .expect(410)
    await request(app)
      .put('/api/users/USER-JESSIE/password')
      .set('Cookie', cookie)
      .send({ password: 'Blocked123!' })
      .expect(410)
  })

  it('does not leak unexpected verifier statuses as HTTP responses', async () => {
    const pool = await createTestPool(true)
    const app = createApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('verifier did not implement this operation'), { status: 501 })
      },
    })

    await request(app).get('/api/users').set('Cookie', 'passauth_test=allowed-session').expect(500)
  })
})
