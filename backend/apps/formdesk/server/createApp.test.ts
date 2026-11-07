import request from 'supertest'
import type { Repository } from './repository'
import { describe, expect, it, vi } from 'vitest'
import { adminUsername, initialPasswordFor, authBridgeToken, decodeAuthBridgePayload, registerCreateAppTestFixture } from '../tests/fixtures/createAppTestFixture'

let repository: Repository
const { createTestApp, setFormDeskAuthUserId } = registerCreateAppTestFixture({
  onSetup: (state) => {
    repository = state.repository
  },
  currentRepository: () => repository,
})

describe('createApp', () => {
  it('retires all public common-master-data write endpoints', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    for (const resource of ['customers', 'serviceCompanies', 'upstreamCompanies', 'products', 'warehouses']) {
      await agent.post('/api/master-data/' + resource).send({}).expect(410, { message: '共同资料已迁移至 Folio，请在资料中心维护' })
      await agent.put('/api/master-data/' + resource + '/source-id').send({}).expect(410)
      await agent.delete('/api/master-data/' + resource + '/source-id').expect(410)
    }
  })
  it('issues and accepts authenticated bridge login tokens', async () => {
    const app = await createTestApp(repository, {
      authBridgeSecret: 'test-bridge-secret',
      sessionCookieName: 'test_session',
    })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const switchToken = await agent.get('/api/auth/switch-token?target=stoka').expect(200)
    expect(decodeAuthBridgePayload(switchToken.body.token)).toMatchObject({
      target: 'stoka',
      username: adminUsername,
    })

    const bridged = request.agent(app)
    const bridgedLogin = await bridged
      .post('/api/auth/bridge-login')
      .send({
        token: authBridgeToken({
          exp: Date.now() + 60_000,
          target: 'formdesk',
          username: adminUsername,
        }),
      })
      .expect(200)
    expect(bridgedLogin.body.currentUser.username).toBe(adminUsername)
    expect(bridgedLogin.body.masterData.customers.length).toBeGreaterThan(0)
    expect(bridgedLogin.body.signingPresets.length).toBeGreaterThan(0)

    const bootstrap = await bridged.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.currentUser.username).toBe(adminUsername)
  })

  it('rejects unauthenticated and wrong-target bridge requests', async () => {
    const app = await createTestApp(repository, {
      authBridgeSecret: 'test-bridge-secret',
      sessionCookieName: 'test_session',
    })

    await request(app).get('/api/auth/switch-token?target=stoka').expect(401)
    await request(app)
      .post('/api/auth/bridge-login')
      .send({
        token: authBridgeToken({
          exp: Date.now() + 60_000,
          target: 'stoka',
          username: adminUsername,
        }),
      })
      .expect(401)
  })

  it('rejects expired, forged, malformed, and unknown-user bridge tokens', async () => {
    const app = await createTestApp(repository, {
      authBridgeSecret: 'test-bridge-secret',
      sessionCookieName: 'test_session',
    })

    const expiredToken = authBridgeToken({
      exp: Date.now() - 1,
      target: 'formdesk',
      username: adminUsername,
    })
    const forgedToken = authBridgeToken(
      {
        exp: Date.now() + 60_000,
        target: 'formdesk',
        username: adminUsername,
      },
      'wrong-secret',
    )
    const unknownUserToken = authBridgeToken({
      exp: Date.now() + 60_000,
      target: 'formdesk',
      username: 'missing-user',
    })

    await request(app).post('/api/auth/bridge-login').send({ token: expiredToken }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: forgedToken }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: 'not-a-token' }).expect(401)
    await request(app).post('/api/auth/bridge-login').send({ token: unknownUserToken }).expect(401)
  })

  it('bridge platform auth mode keeps legacy login working when no platform verifier is configured', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    await request(app)
      .post('/api/auth/login')
      .set('Cookie', 'passauth_session=existing-platform-session')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
  })

  it('bridge platform auth mode keeps legacy login working when platform verification fails', async () => {
    const app = await createTestApp(repository, {
      sessionCookieName: 'test_session',
      verifyPlatformAccess: async () => {
        const error = new Error('stale PassAuth session')
        Object.assign(error, { status: 401 })
        throw error
      },
    })

    await request(app)
      .post('/api/auth/login')
      .set('Cookie', 'passauth_session=stale-platform-session')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
  })

  it('bridge platform auth mode denies a PassAuth session without a FormDesk grant on module APIs', async () => {
    const app = await createTestApp(repository, {
      sessionCookieName: 'test_session',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        const error = new Error('FormDesk access is not enabled')
        Object.assign(error, { status: 403 })
        throw error
      },
    })

    const response = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=denied-session').expect(403)

    expect(response.body.message).toBe('当前账号无权访问该模块')
  })

  it('bridge platform auth mode denies a PassAuth session without a linked local FormDesk profile', async () => {
    const app = await createTestApp(repository, {
      sessionCookieName: 'test_session',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-missing',
        moduleKey: 'formdesk',
        username: 'missing-user',
      }),
    })

    const response = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed-session').expect(403)

    expect(response.body.message).toBe('FormDesk 本地账号不存在')
  })

  it('required platform auth mode denies PassAuth sessions without a FormDesk grant', async () => {
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        const error = new Error('FormDesk access is not enabled')
        Object.assign(error, { status: 403 })
        throw error
      },
    })

    await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=denied-session').expect(403)
  })

  it('required platform auth mode always clears the local session after PassAuth logs out first', async () => {
    const verifyPlatformAccess = vi.fn(async () => {
      throw Object.assign(new Error('stale PassAuth session'), { status: 401 })
    })
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      sessionCookieName: 'test_session',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess,
    })
    const admin = repository.getUserByUsername(adminUsername)

    expect(admin).not.toBeNull()

    const sessionWithoutPassAuth = repository.createSession(admin!.id)
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `test_session=${sessionWithoutPassAuth}`)
      .expect(204)
    expect(repository.getUserBySessionToken(sessionWithoutPassAuth)).toBeNull()

    const sessionWithInvalidPassAuth = repository.createSession(admin!.id)
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', `test_session=${sessionWithInvalidPassAuth}; passauth_test=invalid-session`)
      .expect(204)
    expect(repository.getUserBySessionToken(sessionWithInvalidPassAuth)).toBeNull()
    expect(verifyPlatformAccess).not.toHaveBeenCalled()
  })

  it('treats malformed percent-encoded session cookies as absent instead of returning 500', async () => {
    const verifyPlatformAccess = vi.fn()
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      sessionCookieName: 'test_session',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess,
    })

    await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'test_session=%E0%A4%A; passauth_test=%E0%A4%A')
      .expect(401, { message: '请先登录 PassAuth' })
    expect(verifyPlatformAccess).not.toHaveBeenCalled()
  })

  it('maps PassAuth verifier network and timeout failures to gateway statuses', async () => {
    const networkApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw new Error('upstream unavailable')
      },
    })

    await request(networkApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(502)

    const timeoutApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      },
    })

    await request(timeoutApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(504)
  })

  it('recovers browser document navigation to protected FormDesk APIs through login', async () => {
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('missing session'), { status: 401 })
      },
    })

    const browserResponse = await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'text/html,application/xhtml+xml')
      .expect(302)

    expect(browserResponse.headers.location).toBe('/trada/login?next=%2Ftrada%2Fformdesk%2F')

    await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'application/json')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('required platform auth mode allows an enabled grant with a local FormDesk profile', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-user-junyu')
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'formdesk',
        username: adminUsername,
      }),
    })

    const bootstrap = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed-session').expect(200)

    expect(bootstrap.body.currentUser.username).toBe(adminUsername)
    expect(bootstrap.body.currentUser).toHaveProperty('customerIds')
    expect(bootstrap.body.authUserId).toBe('auth-user-junyu')
    expect(bootstrap.body.authUserId).not.toBe(bootstrap.body.currentUser.id)
    expect(bootstrap.body.currentUser).not.toHaveProperty('passwordHash')
  })

  it('enforces permissions for local product settings', async () => {
    const product = repository.listRecords('products')[0]!
    const user = repository.getUserByUsername('jessie')!
    setFormDeskAuthUserId(user.username, 'auth-user-jessie')
    repository.setUserPermissionOverridesByAuthUserId(
      'auth-user-jessie',
      { allow: [], deny: ['formdesk.productSettings.write'] },
      { actorAuthUserId: 'auth-admin' },
    )
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await agent.put('/api/product-settings/' + product.id).send({ aliasName: '内部名', unit: '箱', requiresContract: true }).expect(403)
  })
  it('requires the product page permission before local product settings can be saved', async () => {
    const product = repository.listRecords('products')[0]!
    const user = repository.getUserByUsername('jessie')!
    setFormDeskAuthUserId(user.username, 'auth-user-jessie')
    repository.setUserPermissionOverridesByAuthUserId(
      'auth-user-jessie',
      { allow: [], deny: ['formdesk.page.products'] },
      { actorAuthUserId: 'auth-admin' },
    )
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await agent.put('/api/product-settings/' + product.id).send({ aliasName: '内部名', unit: '箱', requiresContract: true }).expect(403)
  })
  it('filters bootstrap master data and signing presets by effective read permissions', async () => {
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, {
      internalPlatformToken: 'internal-secret',
      sessionCookieName: 'test_session',
    })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        deny: [
          'formdesk.masterData.products.read',
          'formdesk.masterData.contracts.read',
          'formdesk.signingPresets.read',
        ],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const bootstrap = await jessie.get('/api/bootstrap').expect(200)

    expect(bootstrap.body.masterData.products).toEqual(repository.listRecords('products'))
    expect(bootstrap.body.masterData.contracts).toEqual([])
    expect(bootstrap.body.signingPresets).toEqual([])
    expect(bootstrap.body.masterData.customers).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'customer-tastient' }), expect.objectContaining({ id: 'customer-zhengxin' })]))
  })

  it('allows an administrator to save local product settings', async () => {
    const product = repository.listRecords('products')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await agent.put('/api/product-settings/' + product.id).send({ aliasName: '管理员内部名', unit: '托', requiresContract: false }).expect(200)
  })
  it('forwards the module-scoped PassAuth permission debug token during platform verification', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-user-junyu')
    const verifyPlatformAccess = vi.fn(async () => ({
      accountId: 'auth-user-junyu',
      moduleKey: 'formdesk' as const,
      username: adminUsername,
    }))
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess,
    })

    await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=allowed-session; passauth_debug_formdesk=debug-token')
      .expect(200)

    expect(verifyPlatformAccess).toHaveBeenCalledWith({
      moduleKey: 'formdesk',
      sessionToken: 'allowed-session',
      debugToken: 'debug-token',
    })
  })

  it('exposes PassAuth permission debug context and clears the module debug cookie', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-user-junyu')
    const permissionDebug = {
      actor: {
        accountId: 'auth-user-admin',
        username: 'admin',
        displayName: '管理员',
      },
      target: {
        accountId: 'auth-user-junyu',
        username: adminUsername,
        displayName: '陈经理',
      },
      moduleKey: 'formdesk' as const,
      expiresAt: '2026-05-22T08:30:00.000Z',
    }
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'formdesk',
        username: adminUsername,
        permissionDebug,
      }),
    })
    const cookie = 'passauth_test=allowed-session; passauth_debug_formdesk=debug-token'

    const bootstrap = await request(app).get('/api/bootstrap').set('Cookie', cookie).expect(200)

    expect(bootstrap.body.permissionDebug).toEqual(permissionDebug)

    const exit = await request(app).delete('/api/auth/permission-debug').set('Cookie', cookie).expect(200)

    expect(exit.body).toEqual({ ok: true })
    expect(String(exit.headers['set-cookie'])).toContain('passauth_debug_formdesk=;')
    expect(String(exit.headers['set-cookie'])).toContain('Path=/trada/formdesk')
  })

  it('required platform auth mode retires local account lifecycle while keeping own signature editable', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-user-junyu')
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'formdesk',
        username: adminUsername,
      }),
    })
    const cookie = 'passauth_test=allowed-session'

    await request(app).get('/api/users').set('Cookie', cookie).expect(404)
    await request(app)
      .post('/api/users')
      .set('Cookie', cookie)
      .send({ username: 'blocked', name: 'Blocked', password: 'blocked123' })
      .expect(404)
    await request(app)
      .put('/api/users/user-jessie/password')
      .set('Cookie', cookie)
      .send({ password: 'blocked123' })
      .expect(404)
    await request(app)
      .post('/api/auth/impersonation')
      .set('Cookie', cookie)
      .send({ userId: 'user-jessie' })
      .expect(404)

    const updated = await request(app)
      .put('/api/account/signature')
      .set('Cookie', cookie)
      .send({ signatureImage: 'data:image/png;base64,new-signature' })
      .expect(200)

    expect(updated.body.authenticatedUser).toEqual(
      expect.objectContaining({ username: adminUsername, signatureImage: 'data:image/png;base64,new-signature' }),
    )
    expect(updated.body.currentUser).toEqual(
      expect.objectContaining({ username: adminUsername, signatureImage: 'data:image/png;base64,new-signature' }),
    )
  })

  it('does not persist a platform administrator effective role while updating their signature', async () => {
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-jessie',
        moduleKey: 'formdesk',
        username: 'jessie',
        isPlatformAdmin: true,
      }),
    })

    const response = await request(app)
      .put('/api/account/signature')
      .set('Cookie', 'passauth_test=allowed-session')
      .send({ signatureImage: 'data:image/png;base64,platform-admin-signature' })
      .expect(200)

    expect(response.body.currentUser).toEqual(expect.objectContaining({ role: 'admin' }))
    expect(repository.getUserByAuthUserId('auth-user-jessie')).toEqual(expect.objectContaining({
      role: 'user',
      signatureImage: 'data:image/png;base64,platform-admin-signature',
    }))
  })

  it('required platform auth mode denies username-only local FormDesk profile matches', async () => {
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-not-linked',
        moduleKey: 'formdesk',
        username: adminUsername,
      }),
    })

    const response = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed-session').expect(403)

    expect(response.body.message).toBe('FormDesk 本地账号不存在')
  })

  it('required platform auth mode denies mismatched FormDesk auth_user_id bindings', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-user-other')
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-junyu',
        moduleKey: 'formdesk',
        username: adminUsername,
      }),
    })

    await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed-session').expect(403)
  })

  it('rejects invalid switch-token targets', async () => {
    const app = await createTestApp(repository, {
      authBridgeSecret: 'test-bridge-secret',
      sessionCookieName: 'test_session',
    })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await agent.get('/api/auth/switch-token?target=formdesk').expect(400)
  })

  it('exposes a lightweight current-user endpoint for session keepalive', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    await request(app).get('/api/me').expect(401)

    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const me = await agent.get('/api/me').expect(200)
    expect(me.body.user.username).toBe(adminUsername)
    expect(me.body.user.role).toBe('admin')
    expect(me.body.user).not.toHaveProperty('signatureImage')
  })

  it('can scope the session cookie path', async () => {
    const app = await createTestApp(repository, {
      sessionCookieName: 'test_session',
      sessionCookiePath: '/formdesk',
    })

    const login = await request(app)
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)

    expect(login.headers['set-cookie']?.[0]).toContain('Path=/formdesk')
  })

  it('does not reflect credentialed CORS origins', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const response = await request(app)
      .get('/api/bootstrap')
      .set('Origin', 'https://example.invalid')
      .expect(401)

    expect(response.headers['access-control-allow-origin']).toBeUndefined()
    expect(response.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('adds server timing for api requests', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const response = await request(app).get('/api/bootstrap').expect(401)

    expect(response.headers['server-timing']).toMatch(/app;dur=\d+\.\d/)
  })

  it('adds server timing for malformed api json requests', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const response = await request(app)
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send('{"username":')
      .expect(400, { message: '请求内容格式无效' })

    expect(response.headers['server-timing']).toMatch(/app;dur=\d+\.\d/)
  })
})
