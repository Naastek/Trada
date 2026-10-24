// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createHmac } from 'node:crypto'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createApp } from '../../server/createApp'
import { createTestPool } from '../fixtures/testDb'
import { createListeningTestServer, createSeededTestApp } from '../fixtures/testApp'

function authBridgeToken(
  payload: { username: string; target: 'formdesk' | 'stoka'; exp: number },
  secret = 'test-bridge-secret',
): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = createHmac('sha256', secret).update(body).digest('base64url')
  return `${body}.${signature}`
}

function decodeAuthBridgePayload(token: string): { username: string; target: string; exp: number } {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as {
    username: string
    target: string
    exp: number
  }
}

async function createTestApp(options: Parameters<typeof createApp>[0]) {
  return createListeningTestServer(createApp(options))
}

describe('auth', () => {
  it('keeps identical account IDs, sessions and backup directories private to each fixture', async () => {
    const [first, second] = await Promise.all([createSeededTestApp(), createSeededTestApp()])
    await first.pool.query("update users set display_name = 'FIRST-FIXTURE' where id = 'USER-ADMIN'")
    await second.pool.query("update users set display_name = 'SECOND-FIXTURE' where id = 'USER-ADMIN'")
    expect(first.backupDirectory).not.toBe(second.backupDirectory)
    expect(first.app.address()).not.toEqual(second.app.address())
    const firstAgent = request.agent(first.app)
    const secondAgent = request.agent(second.app)
    const login = await firstAgent.post('/api/auth/login')
      .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    const cookie = login.headers['set-cookie']?.[0]?.split(';')[0]
    expect(cookie).toMatch(/^stoka_session=/)
    const foreignSession = await request(second.app).get('/api/me').set('Cookie', cookie!).expect(200)
    expect(foreignSession.body.user).toBeNull()
    await secondAgent.post('/api/auth/login')
      .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    expect((await firstAgent.get('/api/me').expect(200)).body.user.displayName).toBe('FIRST-FIXTURE')
    expect((await secondAgent.get('/api/me').expect(200)).body.user.displayName).toBe('SECOND-FIXTURE')
  })

  it('protects the frontend release probe at api me in required mode', async () => {
    const pool = await createTestPool(false)
    const requiredApp = await createTestApp({ pool, useMemorySession: true, platformAuthMode: 'required' })
    await request(requiredApp).get('/api/me').expect(401)

    const standaloneApp = await createTestApp({ pool, useMemorySession: true, platformAuthMode: 'off' })
    await request(standaloneApp).get('/api/me').expect(200, { user: null })
  })

  it('logs in admin and returns current user', async () => {
    const { app } = await createSeededTestApp()
    const agent = request.agent(app)

    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin })
      .expect(200)

    expect(login.body.user.role).toBe('admin')
    expect(login.headers['set-cookie']?.[0]).toMatch(/^stoka_session=/)

    const me = await agent.get('/api/me').expect(200)
    expect(me.body.user.username).toBe('admin')
  })

  it('seeds FormDesk-compatible operator accounts', async () => {
    const { app } = await createSeededTestApp()

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'junyu', password: TEST_ONLY_PASSWORDS.compatibleUser })
      .expect(200)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser })
      .expect(200)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'lizizhao', password: TEST_ONLY_PASSWORDS.compatibleUser })
      .expect(200)
  })

  it('issues and accepts authenticated bridge login tokens', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({ authBridgeSecret: 'test-bridge-secret', pool, useMemorySession: true })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'junyu', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)

    const switchToken = await agent.get('/api/auth/switch-token?target=formdesk').expect(200)
    expect(decodeAuthBridgePayload(switchToken.body.token)).toMatchObject({
      target: 'formdesk',
      username: 'junyu',
    })

    const bridged = request.agent(app)
    await bridged
      .post('/api/auth/bridge-login')
      .send({
        token: authBridgeToken({
          exp: Date.now() + 60_000,
          target: 'stoka',
          username: 'junyu',
        }),
      })
      .expect(200)

    const me = await bridged.get('/api/me').expect(200)
    expect(me.body.user.username).toBe('junyu')
  })

  it('rejects unauthenticated and wrong-target bridge requests', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({ authBridgeSecret: 'test-bridge-secret', pool, useMemorySession: true })

    await request(app).get('/api/auth/switch-token?target=formdesk').expect(401)
    await request(app)
      .post('/api/auth/bridge-login')
      .send({
        token: authBridgeToken({
          exp: Date.now() + 60_000,
          target: 'formdesk',
          username: 'junyu',
        }),
      })
      .expect(401)
  })

  it('rejects expired, forged, malformed, and unknown-user bridge tokens', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({ authBridgeSecret: 'test-bridge-secret', pool, useMemorySession: true })
    const expiredToken = authBridgeToken({
      exp: Date.now() - 1,
      target: 'stoka',
      username: 'junyu',
    })
    const forgedToken = authBridgeToken(
      {
        exp: Date.now() + 60_000,
        target: 'stoka',
        username: 'junyu',
      },
      'wrong-secret',
    )
    const unknownUserToken = authBridgeToken({
      exp: Date.now() + 60_000,
      target: 'stoka',
      username: 'missing-user',
    })

    await request(app).post('/api/auth/bridge-login').send({ token: expiredToken }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: forgedToken }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: 'not-a-token' }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: unknownUserToken }).expect(401)
  })

  it('bridge platform auth mode keeps legacy login working when no platform verifier is configured', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({ pool, useMemorySession: true })

    await request(app)
      .post('/api/auth/login')
      .set('Cookie', 'passauth_session=existing-platform-session')
      .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin })
      .expect(200)
  })

  it('bridge platform auth mode keeps legacy login working when platform verification fails', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      verifyPlatformAccess: async () => {
        const error = new Error('stale PassAuth session')
        Object.assign(error, { status: 401 })
        throw error
      },
    })

    await request(app)
      .post('/api/auth/login')
      .set('Cookie', 'passauth_session=stale-platform-session')
      .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin })
      .expect(200)
  })

  it('bridge platform auth mode denies a PassAuth session without a Stoka grant on module APIs', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        const error = new Error('Stoka access is not enabled')
        Object.assign(error, { status: 403 })
        throw error
      },
    })

    const response = await request(app).get('/api/me').set('Cookie', 'passauth_test=denied-session').expect(403)

    expect(response.body.message).toBe('当前账号无权访问该模块')
  })

  it('bridge platform auth mode denies a PassAuth session without a linked local Stoka profile', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-missing',
        moduleKey: 'stoka',
        username: 'missing-user',
      }),
    })

    const response = await request(app).get('/api/me').set('Cookie', 'passauth_test=allowed-session').expect(403)

    expect(response.body.message).toBe('Stoka 本地账号不存在或已停用')
  })

  it('required platform auth mode denies PassAuth sessions without a Stoka grant', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        const error = new Error('Stoka access is not enabled')
        Object.assign(error, { status: 403 })
        throw error
      },
    })

    await request(app).get('/api/me').set('Cookie', 'passauth_test=denied-session').expect(403)
  })

  it('treats a PassAuth platform administrator as a locked Stoka administrator', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu', role = 'dashboard_viewer' where username = 'junyu'")
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'stoka',
        username: 'junyu',
        isPlatformAdmin: true,
      }),
    })

    const response = await request(app)
      .get('/api/me')
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)

    expect(response.body.user).toMatchObject({
      role: 'admin',
      isPlatformAdmin: true,
      modulePermissions: { role: 'admin', locked: true },
    })
    expect(response.body.user.modulePermissions.effectivePermissionKeys).toContain('system.backups.manage')
  })

  it('required platform auth mode allows idempotent local logout after the PassAuth cookie is gone', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
    })

    const response = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', 'stoka_session=stale-local-session')
      .send({})
      .expect(200)

    expect(response.body).toEqual({ ok: true })
    expect(String(response.headers['set-cookie'])).toContain('stoka_session=;')
  })

  it('required platform auth mode reports untyped PassAuth verifier failures as a sanitized bad gateway', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw new Error('credential=secret leaked by module')
      },
    })

    const response = await request(app)
      .get('/api/me')
      .set('Cookie', 'passauth_test=upstream-failure')
      .expect(502)

    expect(response.body.message).toBe('PassAuth 模块访问校验失败')
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
  })

  it.each([
    [401, '请先登录 PassAuth'],
    [403, '当前账号无权访问该模块'],
    [502, 'PassAuth 模块访问校验失败'],
    [504, 'PassAuth 模块访问校验超时'],
  ])('required platform auth mode preserves explicit upstream status %s with safe copy', async (status, expectedMessage) => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('credential=secret leaked by module'), { status })
      },
    })

    const response = await request(app)
      .get('/api/me')
      .set('Cookie', 'passauth_test=upstream-failure')
      .expect(status)

    expect(response.body.message).toBe(expectedMessage)
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
  })

  it('required platform auth mode maps a bare timeout to 504 with sanitized copy', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('credential=secret leaked by timed out verifier'), { name: 'TimeoutError' })
      },
    })

    const response = await request(app)
      .get('/api/me')
      .set('Cookie', 'passauth_test=upstream-timeout')
      .expect(504)

    expect(response.body.message).toBe('PassAuth 模块访问校验超时')
    expect(JSON.stringify(response.body)).not.toContain('credential=secret')
  })

  it('recovers browser document navigation to protected Stoka APIs through login', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('missing session'), { status: 401 })
      },
    })

    const browserResponse = await request(app)
      .get('/api/me')
      .set('Accept', 'text/html,application/xhtml+xml')
      .expect(302)

    expect(browserResponse.headers.location).toBe('/trada/login?next=%2Ftrada%2Fstoka%2F')

    await request(app)
      .get('/api/me')
      .set('Accept', 'application/json')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('required platform auth mode allows an enabled grant with an active local Stoka profile', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const app = await createTestApp({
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

    const me = await request(app).get('/api/me').set('Cookie', 'passauth_test=allowed-session').expect(200)

    expect(me.body.user).toMatchObject({
      authUserId: 'auth-user-junyu',
      username: 'junyu',
      role: 'admin',
    })
    expect(me.body.user).not.toHaveProperty('passwordHash')
  })

  it('forwards the module-scoped PassAuth permission debug token during platform verification', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const verifyPlatformAccess = vi.fn(async () => ({
      accountId: 'auth-user-junyu',
      moduleKey: 'stoka' as const,
      username: 'junyu',
    }))
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess,
    })

    await request(app)
      .get('/api/me')
      .set('Cookie', 'passauth_test=allowed-session; passauth_debug_stoka=debug-token')
      .expect(200)

    expect(verifyPlatformAccess).toHaveBeenCalledWith({
      moduleKey: 'stoka',
      sessionToken: 'allowed-session',
      debugToken: 'debug-token',
    })
  })

  it('exposes PassAuth permission debug context and clears the module debug cookie', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu' where username = 'junyu'")
    const permissionDebug = {
      actor: {
        accountId: 'auth-user-admin',
        username: 'admin',
        displayName: '管理员',
      },
      target: {
        accountId: 'auth-user-junyu',
        username: 'junyu',
        displayName: '陈经理',
      },
      moduleKey: 'stoka' as const,
      expiresAt: '2026-05-22T08:30:00.000Z',
    }
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'stoka',
        username: 'junyu',
        permissionDebug,
      }),
    })
    const cookie = 'passauth_test=allowed-session; passauth_debug_stoka=debug-token'

    const me = await request(app).get('/api/me').set('Cookie', cookie).expect(200)

    expect(me.body.user.permissionDebug).toEqual(permissionDebug)

    const exit = await request(app).delete('/api/auth/permission-debug').set('Cookie', cookie).expect(200)

    expect(exit.body).toEqual({ ok: true })
    expect(String(exit.headers['set-cookie'])).toContain('passauth_debug_stoka=;')
    expect(String(exit.headers['set-cookie'])).toContain('Path=/trada/stoka')
  })

  it('required platform auth mode denies username-only local Stoka profile matches', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({
      pool,
      useMemorySession: true,
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-not-linked',
        moduleKey: 'stoka',
        username: 'junyu',
      }),
    })

    const response = await request(app).get('/api/me').set('Cookie', 'passauth_test=allowed-session').expect(403)

    expect(response.body.message).toBe('Stoka 本地账号不存在或已停用')
  })

  it('required platform auth mode denies enabled grants when the linked Stoka profile is inactive', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-junyu', status = 'inactive' where username = 'junyu'")
    const app = await createTestApp({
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

    const response = await request(app).get('/api/me').set('Cookie', 'passauth_test=allowed-session').expect(403)

    expect(response.body.message).toBe('Stoka 本地账号不存在或已停用')
  })

  it('required platform auth mode denies mismatched Stoka auth_user_id bindings', async () => {
    const pool = await createTestPool(true)
    await pool.query("update users set auth_user_id = 'auth-user-other' where username = 'junyu'")
    const app = await createTestApp({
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

    await request(app).get('/api/me').set('Cookie', 'passauth_test=allowed-session').expect(403)
  })

  it('rejects invalid switch-token targets', async () => {
    const pool = await createTestPool(true)
    const app = await createTestApp({ authBridgeSecret: 'test-bridge-secret', pool, useMemorySession: true })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'junyu', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    await agent.get('/api/auth/switch-token?target=stoka').expect(400)
  })

  it('rejects wrong password', async () => {
    const { app } = await createSeededTestApp()
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: 'bad' })
      .expect(401)
  })

  it('rejects unauthenticated protected routes', async () => {
    const { app } = await createSeededTestApp()
    await request(app).get('/api/parameters').expect(401)
  })

  it('returns a JSON 404 for unknown api routes', async () => {
    const { app } = await createSeededTestApp()
    const response = await request(app)
      .get('/api/route-that-does-not-exist')
      .expect('Content-Type', /json/)
      .expect(404)

    expect(response.body.message).toBe('接口不存在')
  })

  it('allows only admin to access backup management', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query(
      `insert into users (id, username, display_name, role, password_hash, status)
       select 'USER-PLANNER', 'planner', '计划员', 'planner', password_hash, 'active'
       from users where username = 'admin'`,
    )
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'planner', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
    await agent.get('/api/backups').expect(403)
  })
})
