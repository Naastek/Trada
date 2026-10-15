import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from './createApp'
import { HttpError } from './httpError'
import { createRepository, type Repository } from './repository'
import { createTestServerRegistry, type TestServerRegistry } from './testServer'
import { todayInputValue } from '../shared/draftModel'
import type { DraftFormValues } from '../shared/types'

let tempDir = ''
let repository: Repository
let testServers: TestServerRegistry
const adminUsername = 'junyu'
type PdfRenderer = NonNullable<NonNullable<Parameters<typeof createApp>[1]>['renderPdf']>

function initialPasswordFor(username: string): string {
  return `TestOnly-${username}-InitialPassword!`
}

function createTestRepository(sqlitePath: string): Repository {
  return createRepository({ sqlitePath, initialPasswordProvider: initialPasswordFor })
}

async function createTestApp(...args: Parameters<typeof createApp>) {
  return testServers.listen(createApp(...args))
}

function legacyPasswordHash(password: string): string {
  const salt = '00112233445566778899aabbccddeeff'
  const hash = pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex')

  return `pbkdf2_sha256$120000$${salt}$${hash}`
}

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

function setFormDeskAuthUserId(username: string, authUserId: string | null) {
  const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
  db.prepare('update users set auth_user_id = ? where username = ?').run(authUserId, username)
  db.close()
}

function attachmentFilename(response: request.Response): string {
  const disposition = response.headers['content-disposition']
  const matched = disposition?.match(/filename\*=UTF-8''([^;]+)/i)

  return matched ? decodeURIComponent(matched[1]) : ''
}

function buildExportDraft(overrides: Partial<DraftFormValues> = {}): DraftFormValues {
  return {
    serviceCompanyId: 'service-giverny',
    customerId: 'customer-tastient',
    productId: 'product-sample',
    upstreamCompanyName: '星双耀食品供应链有限公司',
    pickupWarehouseName: '天津仓',
    originName: '天津',
    destinationName: '武汉',
    receiverWarehouseName: '武汉冷链仓',
    receiverName: '王丽',
    receiverPhone: '13900000000',
    receiverAddress: '武汉市东西湖区冷链物流园',
    vehicleNumber: '沪A12345',
    vehicleType: '冷藏车',
    driverName: '李强',
    driverPhone: '13700000000',
    driverIdCard: '310101199001011234',
    pickupDate: '2026-04-27',
    shippingDate: '2026-04-27',
    arrivalDate: '2026-04-28',
    fillDate: '2026-04-27',
    pickupTonnage: '30吨',
    shipmentQuantity: '1875',
    batch: '20260101 100 袋',
    upstreamContractNumber: 'UP-001',
    downstreamContractNumber: 'DOWN-001',
    customerReceivingTime: '上午收货',
    pickupNotes: '',
    deliveryNotes: '',
    lineItems: [],
    ...overrides,
  }
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'formdesk-'))
  repository = createTestRepository(join(tempDir, 'test.sqlite'))
  testServers = createTestServerRegistry()
})

afterEach(async () => {
  await testServers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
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

    expect(bootstrap.body.masterData.products).toEqual([])
    expect(bootstrap.body.masterData.contracts).toEqual([])
    expect(bootstrap.body.signingPresets).toEqual([])
    expect(bootstrap.body.masterData.customers).toEqual([
      expect.objectContaining({ id: 'customer-tastient' }),
    ])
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

  it('changes the bootstrap ETag after a user changes their own product favourites', async () => {
    const product = repository.listRecords('products')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const initial = await agent.get('/api/bootstrap').expect(200)
    await agent.put('/api/product-preferences/' + product.id).send({ favorite: true }).expect(200)
    await agent.get('/api/bootstrap').set('If-None-Match', initial.headers.etag).expect(200)
  })

  it('stores hidden master-data keys per user and restores the default-visible state', async () => {
    const product = repository.listRecords('products')[0]!
    const masterDataBefore = repository.listMasterData()
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    const jessie = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const empty = await admin.get('/api/master-data-preferences').expect(200)
    expect(empty.body).toEqual({
      hiddenKeys: {
        customers: [],
        serviceCompanies: [],
        upstreamCompanies: [],
        products: [],
        contracts: [],
        warehouses: [],
      },
    })

    const hidden = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: false })
      .expect(200)
    expect(hidden.body.hiddenKeys.products).toEqual([`local:${product.id}`])
    expect(repository.listMasterData()).toEqual(masterDataBefore)
    const withFolioKey = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: 'folio:sku-expected-id', visible: false })
      .expect(200)
    expect(withFolioKey.body.hiddenKeys.products).toEqual([`local:${product.id}`, 'folio:sku-expected-id'])
    const jessiePreferences = await jessie.get('/api/master-data-preferences').expect(200)
    expect(jessiePreferences.body.hiddenKeys.products).toEqual([])

    const visibleAgain = await admin
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: true })
      .expect(200)
    expect(visibleAgain.body.hiddenKeys.products).toEqual(['folio:sku-expected-id'])
  })

  it('validates master-data preference keys and does not use them to bypass record access', async () => {
    const customers = repository.listRecords('customers')
    const [allowedCustomer, restrictedCustomer] = customers
    expect(allowedCustomer).toBeDefined()
    expect(restrictedCustomer).toBeDefined()
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    repository.setUserCustomerPermissionsByAuthUserId('auth-user-jessie', [allowedCustomer!.id])
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    await agent.put('/api/master-data-preferences/customers').send({ key: `local:${restrictedCustomer!.id}`, visible: false }).expect(404)
    await agent.put('/api/master-data-preferences/customers').send({ key: 'local:../../other-user', visible: false }).expect(400)
    await agent.put('/api/master-data-preferences/customers').send({ key: `local:${allowedCustomer!.id}`, visible: 'false' }).expect(400)
    await agent.put('/api/master-data-preferences/unknown').send({ key: 'folio:record', visible: false }).expect(400)
    await request(app).get('/api/master-data-preferences').expect(401)
  })

  it('allows personal master-data preferences from the draft page when the resource page is not granted', async () => {
    const product = repository.listRecords('products')[0]!
    const user = repository.getUserByUsername('jessie')!
    setFormDeskAuthUserId(user.username, 'auth-user-jessie')
    repository.setUserPermissionOverridesByAuthUserId(
      'auth-user-jessie',
      { allow: [], deny: ['formdesk.page.products', 'formdesk.masterData.products.read'] },
      { actorAuthUserId: 'auth-admin' },
    )
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const result = await agent
      .put('/api/master-data-preferences/products')
      .send({ key: `local:${product.id}`, visible: false })
      .expect(200)
    expect(result.body.hiddenKeys.products).toEqual([`local:${product.id}`])
  })

  it('lets administrators inspect eligible users and atomically update audited display preferences', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    const users = await admin.get('/api/master-data-preferences/users').expect(200)
    expect(users.body.users).toEqual(expect.arrayContaining([
      { id: jessie.id, username: 'jessie', name: 'Jessie' },
      { id: lizizhao.id, username: 'lizizhao', name: '李子钊' },
    ]))
    expect(users.body.users).not.toContainEqual(expect.objectContaining({ username: adminUsername }))

    const detail = await admin.get(`/api/master-data-preferences/users/${jessie.id}`).expect(200)
    expect(detail.body.hiddenKeys.products).toEqual([])
    expect(detail.body.options.products).toEqual(expect.arrayContaining([
      expect.objectContaining({ keys: expect.arrayContaining([expect.stringMatching(/^local:/)]), label: expect.any(String) }),
    ]))
    const productKeys = detail.body.options.products[0].keys as string[]

    repository.setUserMasterDataPreferenceVisibility(jessie.id, 'products', 'folio:retired-preference', false)
    const detailWithRetiredPreference = await admin.get(`/api/master-data-preferences/users/${jessie.id}`).expect(200)
    expect(detailWithRetiredPreference.body.options.products).toContainEqual({
      keys: ['folio:retired-preference'],
      label: '已停用或不可用资料（retired-preference）',
    })
    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id], resource: 'products', keys: ['folio:retired-preference'], visible: true,
    }).expect(200)

    const updated = await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id, jessie.id],
      resource: 'products',
      keys: productKeys,
      visible: false,
    }).expect(200)
    expect(updated.body).toEqual({ updatedUserIds: [jessie.id, lizizhao.id] })
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual(expect.arrayContaining(productKeys))
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).products).toEqual(expect.arrayContaining(productKeys))

    const auditDb = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const audit = auditDb.prepare(
      `select actor_auth_user_id as actorAuthUserId, target_user_id as targetUserId,
              resource_type as resource, preference_keys as preferenceKeys, visible
       from master_data_preference_audit_logs order by rowid asc`,
    ).all() as Array<{ actorAuthUserId: string; targetUserId: string; resource: string; preferenceKeys: string; visible: number }>
    auditDb.close()
    expect(audit.map((row) => ({ ...row, preferenceKeys: JSON.parse(row.preferenceKeys) }))).toEqual([
      { actorAuthUserId: 'user-admin', targetUserId: jessie.id, resource: 'products', preferenceKeys: ['folio:retired-preference'], visible: 1 },
      { actorAuthUserId: 'user-admin', targetUserId: jessie.id, resource: 'products', preferenceKeys: productKeys, visible: 0 },
      { actorAuthUserId: 'user-admin', targetUserId: lizizhao.id, resource: 'products', preferenceKeys: productKeys, visible: 0 },
    ])

    const normalUser = request.agent(app)
    await normalUser.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await normalUser.get('/api/master-data-preferences/users').expect(403)
    await normalUser.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id], resource: 'products', keys: productKeys, visible: true,
    }).expect(403)
  })

  it('validates every batch target data range and rolls the whole batch back when auditing fails', async () => {
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    setFormDeskAuthUserId('lizizhao', 'auth-lizizhao')
    const customers = repository.listRecords('customers')
    repository.setUserCustomerPermissionsByAuthUserId('auth-jessie', [customers[0]!.id])
    repository.setUserCustomerPermissionsByAuthUserId('auth-lizizhao', [customers[1]!.id])
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!

    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id],
      resource: 'customers',
      keys: [`local:${customers[0]!.id}`],
      visible: false,
    }).expect(403)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).customers).toEqual([])
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).customers).toEqual([])

    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    db.exec("create trigger fail_preference_audit before insert on master_data_preference_audit_logs begin select raise(abort, 'audit unavailable'); end")
    db.close()
    const sharedProductKey = `local:${repository.listRecords('products')[0]!.id}`
    await admin.put('/api/master-data-preferences/batch').send({
      userIds: [jessie.id, lizizhao.id],
      resource: 'products',
      keys: [sharedProductKey],
      visible: false,
    }).expect(500)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual([])
    expect(repository.listUserMasterDataPreferenceHiddenKeys(lizizhao.id).products).toEqual([])
  })

  it('keeps local preference administration available when the real administrator lacks a Folio grant', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-admin')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    const jessie = repository.getUserByUsername('jessie')!
    repository.setUserMasterDataPreferenceVisibility(jessie.id, 'products', 'folio:retired-without-grant', false)
    const folioFetch = vi.fn<typeof fetch>()
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async ({ moduleKey }) => {
        if (moduleKey === 'folio') throw new HttpError(403, 'Folio access is not enabled')
        return { accountId: 'auth-admin', moduleKey, username: adminUsername, isPlatformAdmin: true }
      },
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
      folioApiBaseUrl: 'https://folio.test',
      folioServiceToken: 'folio-test-token',
      folioFetch,
    })

    const detail = await request(app)
      .get(`/api/master-data-preferences/users/${jessie.id}`)
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)
    expect(folioFetch).not.toHaveBeenCalled()
    expect(detail.body.options.products).toContainEqual({
      keys: ['folio:retired-without-grant'],
      label: '已停用或不可用资料（retired-without-grant）',
    })

    await request(app).put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: ['folio:retired-without-grant'], visible: true })
      .expect(200)
    await request(app).put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: ['folio:unverified-new-key'], visible: false })
      .expect(403)
  })

  it('previews an eligible user with the target permissions while keeping the administrator identity read-only', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-admin')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    setFormDeskAuthUserId('lizizhao', 'auth-lizizhao')
    const [jessieCustomer, otherCustomer] = repository.listRecords('customers')
    repository.setUserCustomerPermissionsByAuthUserId('auth-jessie', [jessieCustomer!.id])
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    const localProduct = repository.listRecords('products')[0]!
    const boundFolioProduct = {
      id: 'folio-product-bound', kind: 'products', version: 1, availability: 'available', code: null,
      fields: { '产品名称': '已绑定产品', '资料状态': '启用' },
    }
    const unboundFolioProduct = {
      id: 'folio-product-unbound', kind: 'products', version: 1, availability: 'available', code: null,
      fields: { '产品名称': '管理员未绑定产品', '资料状态': '启用' },
    }
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async ({ moduleKey, sessionToken }) => sessionToken === 'admin-session'
        ? { accountId: 'auth-admin', moduleKey, username: adminUsername, isPlatformAdmin: true }
        : { accountId: 'auth-jessie', moduleKey, username: 'jessie', isPlatformAdmin: false },
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
      folioApiBaseUrl: 'https://folio.test',
      folioServiceToken: 'folio-test-token',
      folioFetch: async () => new Response(JSON.stringify({
        records: [boundFolioProduct, unboundFolioProduct],
        mappings: [
          { sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: localProduct.id, recordId: boundFolioProduct.id },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    })
    const admin = request(app)

    const preview = await admin.get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    expect(preview.headers['cache-control']).toContain('no-store')
    expect(preview.body).toMatchObject({
      currentUser: { id: jessie.id, username: 'jessie', role: 'user' },
      authenticatedUser: { id: 'user-admin', username: adminUsername, role: 'admin' },
      preview: { userId: jessie.id, name: 'Jessie' },
    })
    expect(preview.body.masterData.customers).toEqual([
      expect.objectContaining({ id: jessieCustomer!.id }),
    ])
    expect(preview.body.masterData.customers).not.toContainEqual(expect.objectContaining({ id: otherCustomer!.id }))

    const preferenceDetail = await admin.get(`/api/master-data-preferences/users/${jessie.id}`)
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)
    expect(preferenceDetail.body.options.products).toContainEqual({
      keys: [`folio:${unboundFolioProduct.id}`],
      label: '管理员未绑定产品（共同资料）',
    })
    await admin.put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: [`folio:${unboundFolioProduct.id}`], visible: false })
      .expect(200)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toContain(`folio:${unboundFolioProduct.id}`)
    await admin.put('/api/master-data-preferences/batch')
      .set('Cookie', 'passauth_test=admin-session')
      .send({ userIds: [jessie.id], resource: 'products', keys: [`folio:${unboundFolioProduct.id}`], visible: true })
      .expect(200)

    await admin.get('/api/master-data-preferences')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    const previewCatalog = await admin.get('/api/folio-catalog?resource=products')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(200)
    expect(previewCatalog.body.records).toEqual([boundFolioProduct, unboundFolioProduct])
    expect(previewCatalog.body.bindings).toEqual([
      { folioRecordId: boundFolioProduct.id, sourceRecordId: localProduct.id },
    ])
    expect(previewCatalog.body.records).toContainEqual(expect.objectContaining({ id: unboundFolioProduct.id }))
    await admin.put('/api/master-data-preferences/products')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .send({ key: `local:${localProduct.id}`, visible: false })
      .expect(403)
    expect(repository.listUserMasterDataPreferenceHiddenKeys(jessie.id).products).toEqual([])
    await admin.get('/api/auth/switch-token?target=stoka')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(403)
    await admin.get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .set('X-FormDesk-Preview-User', lizizhao.id)
      .expect(404)

    await request(app).get('/api/bootstrap')
      .set('Cookie', 'passauth_test=jessie-session')
      .set('X-FormDesk-Preview-User', jessie.id)
      .expect(403)
  })

  it('changes bootstrap ETag when startup detects externally modified bootstrap data without rewriting it', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const beforeRepair = await agent.get('/api/bootstrap').expect(200)
    const beforeRepairEtag = beforeRepair.headers.etag
    const beforeRepairVersion = repository.getDataVersion()

    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update customers set name = '塔斯汀', short_name = '塔斯汀' where id = 'customer-tastient'").run()
    db.prepare(
      `insert into repository_metadata(key, value)
       values('bootstrap_fingerprint', 'stale-bootstrap-fingerprint')
       on conflict(key) do update set value = excluded.value`,
    ).run()
    db.prepare(
      `insert into repository_metadata(key, value)
       values('data_version', ?)
       on conflict(key) do update set value = excluded.value`,
    ).run(String(beforeRepairVersion))
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.getDataVersion()).toBeGreaterThan(beforeRepairVersion)
    expect(repository.listMasterData().customers).toContainEqual(
      expect.objectContaining({
        id: 'customer-tastient',
        name: '塔斯汀',
        shortName: '塔斯汀',
      }),
    )

    const repairedApp = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const repairedAgent = request.agent(repairedApp)

    await repairedAgent
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    const afterRepair = await repairedAgent.get('/api/bootstrap').set('If-None-Match', beforeRepairEtag).expect(200)

    expect(afterRepair.headers.etag).not.toBe(beforeRepairEtag)
  })

  it('keeps bootstrap data version and ETag stable across no-op repository restarts', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const firstBootstrap = await agent.get('/api/bootstrap').expect(200)
    const firstVersion = repository.getDataVersion()
    const firstEtag = firstBootstrap.headers.etag

    repository.close()
    repository = createTestRepository(sqlitePath)

    const restartedApp = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const restartedAgent = request.agent(restartedApp)

    await restartedAgent
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    const restartedBootstrap = await restartedAgent.get('/api/bootstrap').expect(200)

    expect(repository.getDataVersion()).toBe(firstVersion)
    expect(restartedBootstrap.headers.etag).toBe(firstEtag)
  })

  it('preserves legacy contracts with blank customer ids during schema startup and flags them for repair', () => {
    const sqlitePath = join(tempDir, 'legacy-contracts.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table contracts (
        id text primary key,
        customer_id text not null default '',
        contract_number text not null unique,
        contract_type text not null default 'general',
        added_date text not null default '',
        description text not null default ''
      );
    `)
    db.prepare(
      `insert into contracts(id, customer_id, contract_number, contract_type, added_date, description)
       values(?, ?, ?, ?, ?, ?)`,
    ).run('contract-legacy-orphan', '', 'LEGACY-ORPHAN-001', 'general', '', '缺客户归属的历史合同')
    db.close()

    repository = createTestRepository(sqlitePath)

    const inspected = new DatabaseSync(sqlitePath)
    const preserved = inspected
      .prepare(
        `select
           id,
           customer_id as customerId,
           contract_number as contractNumber,
           description
         from contracts
         where id = ?`,
      )
      .get('contract-legacy-orphan')
    const repairFlag = inspected
      .prepare("select value from repository_metadata where key = 'contracts_missing_customer_id_ids'")
      .get() as { value: string } | undefined
    inspected.close()

    expect(preserved).toEqual({
      id: 'contract-legacy-orphan',
      customerId: '',
      contractNumber: 'LEGACY-ORPHAN-001',
      description: '缺客户归属的历史合同',
    })
    expect(repairFlag).toEqual({ value: JSON.stringify(['contract-legacy-orphan']) })
  })

  it('migrates existing products to require contracts by default', () => {
    const sqlitePath = join(tempDir, 'legacy-products.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table products (
        id text primary key,
        official_name text not null,
        alias_name text not null default '',
        specification text not null default '',
        unit text not null default ''
      );
    `)
    db.prepare(
      `insert into products(id, official_name, alias_name, specification, unit)
       values(?, ?, ?, ?, ?)`,
    ).run('product-legacy', '历史产品', '历史别称', '10kg/箱', '箱')
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.listMasterData().products).toContainEqual({
      id: 'product-legacy',
      officialName: '历史产品',
      aliasName: '历史别称',
      specification: '10kg/箱',
      unit: '箱',
      requiresContract: true,
    })
  })

  it('preserves a seeded customer whose maintained full name equals its short name', () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.prepare("update customers set name = '塔斯汀', short_name = '塔斯汀' where id = 'customer-tastient'").run()
    db.close()

    repository = createTestRepository(sqlitePath)

    expect(repository.listMasterData().customers).toContainEqual(
      expect.objectContaining({
        id: 'customer-tastient',
        name: '塔斯汀',
        shortName: '塔斯汀',
      }),
    )
  })

  it('migrates creator-scoped customer-name uniqueness back to global uniqueness', () => {
    const sqlitePath = join(tempDir, 'legacy-customer-name.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table customers (
        id text primary key,
        name text not null,
        short_name text not null default '',
        created_by_user_id text not null default '',
        pickup_service_company_id text not null default '',
        delivery_service_company_id text not null default ''
      );
      create unique index customers_name_creator_unique on customers(name, created_by_user_id);
    `)
    db.prepare('insert into customers(id, name, short_name, created_by_user_id) values(?, ?, ?, ?)').run(
      'customer-legacy',
      '历史客户有限公司',
      '历史客户',
      'user-legacy',
    )
    db.close()

    repository = createTestRepository(sqlitePath)

    const operatorA = repository.createUser({
      username: 'legacy-a',
      name: '旧库用户A',
      role: 'user',
      customerIds: [],
    })
    const customerA = repository.createRecord('customers', {
      name: '迁移同名客户有限公司',
      shortName: '迁移同名',
    }, operatorA)
    const operatorB = repository.createUser({
      username: 'legacy-b',
      name: '旧库用户B',
      role: 'user',
      customerIds: [],
    })
    expect(() =>
      repository.createRecord('customers', {
        name: '迁移同名客户有限公司',
        shortName: '迁移同名',
      }, operatorB),
    ).toThrow('客户已存在，请联系管理员开通该客户权限')
    expect(repository.listMasterData(repository.getUserByUsername('legacy-a') ?? undefined).customers).toEqual([
      expect.objectContaining({ id: customerA.id, name: '迁移同名客户有限公司' }),
    ])
    expect(repository.listMasterData(repository.getUserByUsername('legacy-b') ?? undefined).customers).toEqual([])
  })

  it('preserves the reserved admin username while rotating its legacy weak password', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    const oldInitialPasswordHash = legacyPasswordHash('admin123')
    db.prepare(
      `update users
       set username = 'admin',
           password_hash = ?,
           initial_password_hash = ?
       where id = 'user-admin'`,
    ).run(oldInitialPasswordHash, oldInitialPasswordHash)
    db.close()

    repository = createTestRepository(sqlitePath)
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    expect(repository.getUserByUsername('admin')).toMatchObject({ id: 'user-admin', username: 'admin' })
    expect(repository.getUserByUsername(adminUsername)).toBeNull()
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' }).expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'admin', password: initialPasswordFor('admin') })
      .expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(401)

    const inspected = new DatabaseSync(sqlitePath)
    const rotated = inspected
      .prepare('select password_hash as passwordHash, initial_password_hash as initialPasswordHash from users where id = ?')
      .get('user-admin') as { passwordHash: string; initialPasswordHash: string | null }
    inspected.close()

    expect(rotated.passwordHash).not.toBe(oldInitialPasswordHash)
    expect(rotated.initialPasswordHash).toBe(rotated.passwordHash)
  })

  it('migrates every seeded account still using the previous shared initial password', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    repository.close()

    const db = new DatabaseSync(sqlitePath)
    const oldInitialPasswordHash = legacyPasswordHash('admin123')
    db.prepare(
      `update users
       set password_hash = ?,
           initial_password_hash = null
       where username in ('junyu', 'jessie', 'lizizhao')`,
    ).run(oldInitialPasswordHash)
    db.close()

    repository = createTestRepository(sqlitePath)
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })

    for (const username of [adminUsername, 'jessie', 'lizizhao']) {
      await request(app).post('/api/auth/login').send({ username, password: 'admin123' }).expect(401)
      await request(app)
        .post('/api/auth/login')
        .send({ username, password: initialPasswordFor(username) })
        .expect(200)
    }
  })

  it('keeps FormDesk contracts writable while common data is Folio-only', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/master-data/contracts').send({}).expect(401)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const customer = repository.listRecords('customers')[0]!
    const created = await agent.post('/api/master-data/contracts').send({ customerId: customer.id, contractNumber: 'FD-LOCAL-001', contractType: 'general' }).expect(201)
    await agent.delete('/api/master-data/contracts/' + created.body.id).expect(204)
  })
  it('rejects a customer default subject that the user cannot access', async () => {
    const customer = repository.listRecords('customers')[0]!
    const subject = repository.listRecords('serviceCompanies')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') }).expect(200)
    await agent.put('/api/customer-settings/' + customer.id).send({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: '' }).expect(403)
  })
  it('scopes signature presets to their owner, including admins', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const users = repository.listUsers()
    const jessieUser = users.find((user) => user.username === 'jessie')
    const lizizhaoUser = users.find((user) => user.username === 'lizizhao')
    expect(jessieUser).toBeTruthy()
    expect(lizizhaoUser).toBeTruthy()
    const jessieAccount = jessieUser!
    const lizizhaoAccount = lizizhaoUser!

    const adminBootstrap = await admin.get('/api/bootstrap').expect(200)
    const jessiePreset = repository
      .listSigningPresets(jessieAccount)
      .find((preset) => preset.kind === 'signature' && preset.userId === jessieAccount.id)
    const lizizhaoPreset = repository
      .listSigningPresets(lizizhaoAccount)
      .find((preset) => preset.kind === 'signature' && preset.userId === lizizhaoAccount.id)

    expect(adminBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: jessieAccount.id }),
    )
    expect(adminBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: lizizhaoAccount.id }),
    )

    expect(jessiePreset).toEqual(expect.objectContaining({ name: 'Jessie签名' }))
    expect(lizizhaoPreset).toEqual(expect.objectContaining({ name: '李子钊签名' }))

    const adminUpdate = await admin.put(`/api/signing-presets/${jessiePreset!.id}`).send({
      ...jessiePreset,
      name: 'Jessie默认签名',
      isDefault: true,
      defaultLayers: {
        pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        delivery: { x: 101, y: 22, width: 198, height: 76, rotation: -4 },
      },
    })

    expect(adminUpdate.status).toBe(403)

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const jessieUpdate = await jessie.put(`/api/signing-presets/${jessiePreset!.id}`).send({
      ...jessiePreset,
      name: 'Jessie默认签名',
      isDefault: true,
      defaultLayers: {
        pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        delivery: { x: 101, y: 22, width: 198, height: 76, rotation: -4 },
      },
    })

    expect(jessieUpdate.status).toBe(200)
    expect(jessieUpdate.body).toEqual(
      expect.objectContaining({
        userId: jessieAccount.id,
        name: 'Jessie默认签名',
        defaultLayers: expect.objectContaining({
          pickup: { x: 91, y: 12, width: 188, height: 66, rotation: 8 },
        }),
      }),
    )

    const jessieBootstrap = await jessie.get('/api/bootstrap').expect(200)

    expect(jessieBootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({ id: jessiePreset!.id, userId: jessieAccount.id, name: 'Jessie默认签名' }),
    )
    expect(jessieBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: lizizhaoPreset!.id }),
    )

    const lizizhao = request.agent(app)
    await lizizhao.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') }).expect(200)
    const lizizhaoBootstrap = await lizizhao.get('/api/bootstrap').expect(200)

    expect(lizizhaoBootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({ id: lizizhaoPreset!.id, userId: lizizhaoAccount.id }),
    )
    expect(lizizhaoBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: jessiePreset!.id }),
    )

    const forbidden = await jessie.put(`/api/signing-presets/${lizizhaoPreset!.id}`).send({
      ...lizizhaoPreset,
      name: '越权签名',
    })

    expect(forbidden.status).toBe(403)

    const createdByJessie = await jessie.post('/api/signing-presets').send({
      kind: 'signature',
      name: 'Jessie补充签名',
      imageData: 'data:image/png;base64,jessie-extra',
      userId: lizizhaoAccount.id,
      isDefault: true,
    })

    expect(createdByJessie.status).toBe(201)
    expect(createdByJessie.body).toEqual(
      expect.objectContaining({
        kind: 'signature',
        name: 'Jessie补充签名',
        userId: jessieAccount.id,
        isDefault: true,
      }),
    )
  })

  it('keeps renamed admin accounts scoped to their own signature', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const users = repository.listUsers()
    const jessieUser = users.find((user) => user.username === 'jessie')
    const lizizhaoUser = users.find((user) => user.username === 'lizizhao')
    expect(jessieUser).toBeTruthy()
    expect(lizizhaoUser).toBeTruthy()
    const jessieAccount = jessieUser!
    const lizizhaoAccount = lizizhaoUser!

    await request(app).post('/api/auth/login').send({ username: 'admin', password: initialPasswordFor('admin') }).expect(401)

    const renamedBootstrap = await admin.get('/api/bootstrap').expect(200)

    expect(renamedBootstrap.body.currentUser).toEqual(expect.objectContaining({ username: adminUsername, role: 'admin' }))
    expect(renamedBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: jessieAccount.id }),
    )
    expect(renamedBootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ kind: 'signature', userId: lizizhaoAccount.id }),
    )
  })

  it('binds contracts to customers and filters them by account permissions', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await admin.get('/api/bootstrap')
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )
    const zhengxinCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '正新',
    )

    expect(bootstrap.body.masterData.contracts).toEqual([])

    await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'TST-2026-001',
      contractType: 'downstream',
      description: '塔斯汀业务',
    })
    await admin.post('/api/master-data/contracts').send({
      customerId: zhengxinCustomer.id,
      contractNumber: 'ZX-2026-001',
      contractType: 'upstream',
      description: '正新业务',
    })

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') })
    const jessieBootstrap = await jessie.get('/api/bootstrap')

    expect(jessieBootstrap.body.masterData.contracts).toEqual([
      expect.objectContaining({ contractNumber: 'TST-2026-001', customerId: tastientCustomer.id }),
    ])

    const lizizhao = request.agent(app)
    await lizizhao.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') })
    const lizizhaoBootstrap = await lizizhao.get('/api/bootstrap')

    expect(lizizhaoBootstrap.body.masterData.contracts).toEqual([
      expect.objectContaining({ contractNumber: 'ZX-2026-001', customerId: zhengxinCustomer.id }),
    ])

    const forbidden = await jessie.post('/api/master-data/contracts').send({
      customerId: zhengxinCustomer.id,
      contractNumber: 'JESSIE-ZX-2026-001',
      contractType: 'upstream',
      description: '越权合同',
    })

    expect(forbidden.status).toBe(403)
  })

  it('keeps pending Folio customers out of normal FormDesk lists until activation', async () => {
    const user = repository.getUserByUsername('jessie')!
    const provision = repository.provisionFolioRecord('customers', 'folio-customer-pending', { name: '待接入客户', shortName: '待接入', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }, { name: 'folio-customer-pending' }, user)
    expect(repository.listRecords('customers', user)).not.toContainEqual(expect.objectContaining({ id: provision.record.id }))
    repository.activateFolioRecord('customers', provision.record.id, user)
    expect(repository.listRecords('customers', repository.getUserByUsername('jessie')!)).toContainEqual(expect.objectContaining({ id: provision.record.id }))
  })
  it('rejects a Folio binding retry with different field identities', async () => {
    const first = repository.provisionFolioRecord('products', 'folio-product-identity', { officialName: '身份产品', aliasName: '', specification: '', unit: '', requiresContract: true }, { officialName: 'folio-product-identity' })
    expect(() => repository.provisionFolioRecord('products', 'folio-product-identity', { officialName: '身份产品', aliasName: '', specification: '', unit: '', requiresContract: true }, { specification: 'folio-sku-other' })).toThrow('Folio 资料已选择不同字段绑定')
    expect(repository.findFolioBindingSource('products', 'folio-product-identity')).toBe(first.record.id)
  })
  it('lets admins assign a customer to FormDesk users from the customer page permissions API', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )
    const jessie = repository.getUserByUsername('jessie')
    const lizizhao = repository.getUserByUsername('lizizhao')

    const initialAssignments = await admin.get('/api/customer-assignments').expect(200)
    expect(initialAssignments.body.users).toContainEqual(
      expect.objectContaining({ id: jessie?.id, username: 'jessie', name: 'Jessie' }),
    )
    expect(initialAssignments.body.assignments[tastientCustomer.id]).toContain(jessie?.id)

    const updatedAssignments = await admin
      .put(`/api/customer-assignments/${tastientCustomer.id}`)
      .send({ userIds: [lizizhao?.id] })
      .expect(200)

    expect(updatedAssignments.body.assignments[tastientCustomer.id]).toEqual([lizizhao?.id])
    expect(repository.getUserByUsername('jessie')?.customerIds).not.toContain(tastientCustomer.id)
    expect(repository.getUserByUsername('lizizhao')?.customerIds).toContain(tastientCustomer.id)

    const normalUser = request.agent(app)
    await normalUser.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    await normalUser
      .put(`/api/customer-assignments/${tastientCustomer.id}`)
      .send({ userIds: [jessie?.id] })
      .expect(403)
  })

  it('keeps products selectable for every FormDesk user while favourites stay personal', async () => {
    const product = repository.listRecords('products')[0]!
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!
    repository.setUserFavoriteProduct(jessie.id, product.id, true)
    expect(repository.listRecords('products', jessie)).toContainEqual(expect.objectContaining({ id: product.id }))
    expect(repository.listRecords('products', lizizhao)).toContainEqual(expect.objectContaining({ id: product.id }))
    expect(repository.getUserByUsername('lizizhao')?.favoriteProductIds).not.toContain(product.id)
  })
  it('attributes visibility changes to the real administrator during permission debug', async () => {
    setFormDeskAuthUserId(adminUsername, 'auth-debug-target')
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    const permissionDebug = {
      actor: { accountId: 'auth-real-admin', username: 'real-admin', displayName: '真实管理员' },
      target: { accountId: 'auth-debug-target', username: adminUsername, displayName: '调试目标' },
      moduleKey: 'formdesk' as const,
      expiresAt: '2026-07-20T18:00:00.000Z',
    }
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-debug-target',
        moduleKey: 'formdesk',
        username: adminUsername,
        permissionDebug,
      }),
      listAssignableUsers: async () => [
        { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie' },
      ],
    })
    const productId = repository.listMasterData().products[0]!.id

    await request(app)
      .put(`/api/master-data-visibility/products/${productId}`)
      .set('Cookie', 'passauth_test=allowed-session; passauth_debug_formdesk=debug-token')
      .send({ userIds: [] })
      .expect(200)

    const auditDb = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const audit = auditDb.prepare(
      `select actor_auth_user_id as actorAuthUserId, actor_username as actorUsername,
              actor_display_name as actorDisplayName
       from master_data_visibility_audit_logs
       order by rowid desc limit 1`,
    ).get() as { actorAuthUserId: string; actorUsername: string; actorDisplayName: string }
    auditDb.close()
    expect(audit).toEqual({
      actorAuthUserId: 'auth-real-admin',
      actorUsername: 'real-admin',
      actorDisplayName: '真实管理员',
    })
  })

  it('updates only FormDesk-local product settings', async () => {
    const product = repository.listRecords('products')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const updated = await agent.put('/api/product-settings/' + product.id).send({ aliasName: '本地别称', unit: '托', requiresContract: false }).expect(200)
    expect(updated.body).toMatchObject({ aliasName: '本地别称', unit: '托', requiresContract: false })
    await agent.put('/api/master-data/products/' + product.id).send({}).expect(410)
  })
  it('stores contract added dates and returns newest contracts first', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await admin.get('/api/bootstrap')
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )

    const oldContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'A-OLD-2026',
      contractType: 'upstream',
      addedDate: '2026-04-01',
      description: '旧合同',
    })
    const newContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'Z-NEW-2026',
      contractType: 'upstream',
      addedDate: '2026-04-29',
      description: '新合同',
    })
    const defaultDateContract = await admin.post('/api/master-data/contracts').send({
      customerId: tastientCustomer.id,
      contractNumber: 'M-TODAY-2026',
      contractType: 'upstream',
      description: '默认日期合同',
    })

    expect(oldContract.body).toMatchObject({ contractNumber: 'A-OLD-2026', addedDate: '2026-04-01' })
    expect(newContract.body).toMatchObject({ contractNumber: 'Z-NEW-2026', addedDate: '2026-04-29' })
    expect(defaultDateContract.body).toMatchObject({
      contractNumber: 'M-TODAY-2026',
      addedDate: todayInputValue(),
    })

    const nextBootstrap = await admin.get('/api/bootstrap')

    expect(
      nextBootstrap.body.masterData.contracts
        .filter((contract: { contractNumber: string }) =>
          ['A-OLD-2026', 'Z-NEW-2026'].includes(contract.contractNumber),
        )
        .map((contract: { contractNumber: string }) => contract.contractNumber),
    ).toEqual(['Z-NEW-2026', 'A-OLD-2026'])
  })

  it('saves customer default subjects through the dedicated local settings API', async () => {
    const customer = repository.listRecords('customers')[0]!
    const subject = repository.listRecords('serviceCompanies')[0]!
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const updated = await agent.put('/api/customer-settings/' + customer.id).send({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: subject.id }).expect(200)
    expect(updated.body).toMatchObject({ pickupServiceCompanyId: subject.id, deliveryServiceCompanyId: subject.id })
  })
  it('preserves existing placeholder account signatures during seed startup', async () => {
    const sqlitePath = join(tempDir, 'test.sqlite')
    const placeholderSignature = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>负责人签名</text></svg>',
    )}`

    repository.close()
    const db = new DatabaseSync(sqlitePath)
    db.prepare("update users set signature_image = ? where username in ('jessie', 'lizizhao')").run(
      placeholderSignature,
    )
    db.close()
    repository = createTestRepository(sqlitePath)

    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') })

    const bootstrap = await jessie.get('/api/bootstrap')

    expect(bootstrap.body.currentUser.signatureImage).toBe(placeholderSignature)
  })

  it('retires public local account lifecycle APIs while keeping own signature editable', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const jessie = repository.listUsers().find((user) => user.username === 'jessie')
    expect(jessie).toBeTruthy()

    await admin.get('/api/users').expect(404)
    await admin
      .post('/api/users')
      .send({ username: 'blocked', name: 'Blocked', password: 'blocked123' })
      .expect(404)
    await admin
      .put(`/api/users/${jessie!.id}`)
      .send({ username: 'jessie', name: 'Jessie', customerIds: [] })
      .expect(404)
    await admin.put(`/api/users/${jessie!.id}/password`).send({ password: 'blocked123' }).expect(404)
    await admin.post(`/api/users/${jessie!.id}/reset-initial-password`).expect(404)
    await admin.post('/api/auth/impersonation').send({ userId: jessie!.id }).expect(404)
    await admin.delete('/api/auth/impersonation').expect(404)

    const jessieAgent = request.agent(app)
    await jessieAgent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const updated = await jessieAgent
      .put('/api/account/signature')
      .send({ signatureImage: 'data:image/png;base64,self-signature' })
      .expect(200)

    expect(updated.body.currentUser).toEqual(
      expect.objectContaining({ username: 'jessie', signatureImage: 'data:image/png;base64,self-signature' }),
    )
  })

  it('keeps different users logged in while limiting each account to one session', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const firstAdminDevice = request.agent(app)
    const secondAdminDevice = request.agent(app)
    const jessieDevice = request.agent(app)

    await firstAdminDevice
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)
    await jessieDevice
      .post('/api/auth/login')
      .send({ username: 'jessie', password: initialPasswordFor('jessie') })
      .expect(200)

    await firstAdminDevice.get('/api/bootstrap').expect(200)
    await jessieDevice.get('/api/bootstrap').expect(200)

    await secondAdminDevice
      .post('/api/auth/login')
      .send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
      .expect(200)

    await firstAdminDevice.get('/api/bootstrap').expect(401)
    await secondAdminDevice.get('/api/bootstrap').expect(200)
    await jessieDevice.get('/api/bootstrap').expect(200)

  })

  it('uses explicit local roles without exposing account simulation', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const users = repository.listUsers()
    const adminUser = users.find((user) => user.username === adminUsername)
    const jessieUser = users.find((user) => user.username === 'jessie')

    expect(adminUser).toEqual(expect.objectContaining({ role: 'admin' }))
    expect(jessieUser).toEqual(expect.objectContaining({ role: 'user' }))

    await admin.post('/api/auth/impersonation').send({ userId: jessieUser!.id }).expect(404)
    await admin.delete('/api/auth/impersonation').expect(404)

    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.currentUser).toEqual(expect.objectContaining({ username: adminUsername, role: 'admin' }))
    expect(bootstrap.body.simulatedUser).toBeUndefined()
  })

  it('keeps bootstrap ETag unchanged after rejected account simulation', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)

    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const jessieUser = repository.listUsers().find((user) => user.username === 'jessie')
    expect(jessieUser).toBeTruthy()
    const initialBootstrap = await admin.get('/api/bootstrap').expect(200)
    const initialEtag = initialBootstrap.headers.etag
    const initialDataVersion = repository.getDataVersion()

    await admin.post('/api/auth/impersonation').send({ userId: jessieUser!.id }).expect(404)

    expect(repository.getDataVersion()).toBe(initialDataVersion)

    const restoredBootstrap = await admin.get('/api/bootstrap').expect(200)

    expect(restoredBootstrap.headers.etag).toBe(initialEtag)
    expect(restoredBootstrap.body.simulatedUser).toBeUndefined()
  })


  it('stores shared signing presets for stamps', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')

    const created = await agent.post('/api/signing-presets').send({
      kind: 'stamp',
      name: '委托方业务章',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
      serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
      isDefault: true,
    })

    expect(created.status).toBe(201)
    expect(created.body).toEqual(
      expect.objectContaining({
        kind: 'stamp',
        name: '委托方业务章',
        serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
        isDefault: true,
      }),
    )

    const afterCreate = await agent.get('/api/bootstrap')
    expect(afterCreate.body.signingPresets).toContainEqual(
      expect.objectContaining({
        id: created.body.id,
        kind: 'stamp',
        name: '委托方业务章',
        serviceCompanyId: bootstrap.body.masterData.serviceCompanies[0].id,
        isDefault: true,
      }),
    )
    expect(
      afterCreate.body.signingPresets.filter((preset: { kind: string; isDefault: boolean }) =>
        preset.kind === 'stamp' && preset.isDefault,
      ),
    ).toHaveLength(1)

    const updated = await agent.put(`/api/signing-presets/${created.body.id}`).send({
      kind: 'stamp',
      name: '委托方业务章新版',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp-new%22%3E%3C/svg%3E',
      serviceCompanyId: '',
      isDefault: true,
    })

    expect(updated.status).toBe(200)
    expect(updated.body.name).toBe('委托方业务章新版')
    expect(updated.body.serviceCompanyId).toBe('')

    const deleted = await agent.delete(`/api/signing-presets/${created.body.id}`)
    const afterDelete = await agent.get('/api/bootstrap')

    expect(deleted.status).toBe(204)
    expect(afterDelete.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ id: created.body.id }),
    )
  })

  it('keeps signing presets local while subjects are managed in Folio', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    await agent.post('/api/master-data/serviceCompanies').send({ name: 'Folio 主体' }).expect(410)
    const created = await agent.post('/api/signing-presets').send({ kind: 'stamp', name: '本地图章', imageData: 'data:image/png;base64,c3RhbXA=', documentSides: ['pickup', 'delivery'] }).expect(201)
    await agent.delete('/api/signing-presets/' + created.body.id).expect(204)
  })
  it('stores default signing layer geometry with signing presets', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const created = await agent.post('/api/signing-presets').send({
      kind: 'stamp',
      name: '带默认位置业务章',
      imageData: 'data:image/svg+xml,%3Csvg%20data-kind%3D%22stamp%22%3E%3C/svg%3E',
      isDefault: false,
      defaultLayers: {
        pickup: { x: 101, y: 12, width: 190, height: 98, rotation: 8 },
        delivery: { x: 202, y: 24, width: 180, height: 88, rotation: -4 },
      },
    })

    expect(created.status).toBe(201)
    expect(created.body.defaultLayers).toEqual({
      pickup: { x: 101, y: 12, width: 190, height: 98, rotation: 8 },
      delivery: { x: 202, y: 24, width: 180, height: 88, rotation: -4 },
    })

    const updated = await agent.put(`/api/signing-presets/${created.body.id}`).send({
      ...created.body,
      defaultLayers: {
        pickup: { x: 111, y: 22, width: 210, height: 108, rotation: 10 },
        delivery: { x: 212, y: 34, width: 200, height: 98, rotation: -2 },
      },
    })

    expect(updated.status).toBe(200)
    expect(updated.body.defaultLayers.pickup).toEqual({ x: 111, y: 22, width: 210, height: 108, rotation: 10 })
  })

  it('exports a temporary PDF without exposing document history routes', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')
    const customerId = bootstrap.body.masterData.customers[0].id
    const linkedStamp = bootstrap.body.signingPresets.find(
      (preset: { kind: string; serviceCompanyId?: string }) => preset.kind === 'stamp' && preset.serviceCompanyId,
    )
    const serviceCompanyId = linkedStamp.serviceCompanyId
    const productId = bootstrap.body.masterData.products[0].id

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: {
        serviceCompanyId,
        customerId,
        productId,
        upstreamCompanyName: '星双耀食品供应链有限公司',
        pickupWarehouseName: '天津仓',
        originName: '天津',
        destinationName: '武汉',
        receiverWarehouseName: '武汉冷链仓',
        receiverName: '王丽',
        receiverPhone: '13900000000',
        receiverAddress: '武汉市东西湖区冷链物流园',
        vehicleNumber: '沪A12345',
        vehicleType: '冷藏车',
        driverName: '李强',
        driverPhone: '13700000000',
        driverIdCard: '310101199001011234',
        pickupDate: '2026-04-27',
        shippingDate: '2026-04-27',
        arrivalDate: '2026-04-28',
        fillDate: '2026-04-27',
        pickupTonnage: '30吨',
        shipmentQuantity: '1875',
        batch: '20260101 100 袋',
        upstreamContractNumber: 'UP-001',
        downstreamContractNumber: 'DOWN-001',
        customerReceivingTime: '上午收货',
        pickupNotes: '',
        deliveryNotes: '',
        lineItems: [],
      },
      signatureLayers: {
        pickup: [
          {
            id: 'layer-export-stamp',
            presetId: linkedStamp.id,
            kind: 'stamp',
            name: '导出测试章',
            imageUrl: 'data:image/svg+xml,%3Csvg%20data-forged%3D%22true%22%3E%3C/svg%3E',
            x: 360,
            y: 20,
            width: 120,
            height: 80,
            rotation: 0,
          },
        ],
        delivery: [],
      },
    })

    expect(response.status).toBe(200)
    expect(response.headers['content-type']).toBe('application/pdf')
    const renderedStampLayers = renderPdf.mock.calls[0][0].pickupDocument.signatureLayers.pickup
      .filter((layer) => layer.kind === 'stamp')
      .map((layer) => ({ imageUrl: layer.imageUrl, name: layer.name }))
    expect(renderedStampLayers).toEqual([{ imageUrl: linkedStamp.imageData, name: linkedStamp.name }])
    expect(renderedStampLayers).not.toContainEqual(expect.objectContaining({ name: '导出测试章' }))
    expect(renderPdf.mock.calls[0][1]).toBe('pickup')

    const history = await agent.get('/api/documents')
    expect(history.status).toBe(404)
  })

  it.each([false, true])('freezes Folio revisions and rechecks current access with deduplication=%s', async evidenceDeduplicationEnabled => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled })
    const provision = repository.provisionFolioRecord(
      'serviceCompanies',
      'folio-service-freeze',
      { name: '当前主体', shortName: '当前' },
      { name: 'folio-service-freeze', shortName: 'folio-service-freeze' },
    )
    repository.activateFolioRecord('serviceCompanies', provision.record.id)
    const renderPdf = vi.fn<PdfRenderer>(async () => Buffer.from('%PDF-1.4 frozen'))
    const folioFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (!url.endsWith('/internal/consumers/formdesk/source-snapshots')) throw new Error(`unexpected Folio request: ${url}`)
      return new Response(JSON.stringify({
        snapshots: [{
          sourceTable: 'service_companies',
          sourceRecordId: provision.record.id,
          managed: true,
          selectable: true,
          fields: { name: '冻结主体', shortName: '冻结' },
          revisions: [{
            recordId: 'folio-service-freeze', kind: 'entities', version: 7,
            evidenceAt: '2026-09-20T00:00:00.000Z', source: 'user', metadataCompleteness: 'current',
            code: 'ENT-7', availability: 'available', fields: { 全名: '冻结主体', 简称: '冻结' },
          }],
          fieldRefs: {
            name: { recordId: 'folio-service-freeze', kind: 'entities', version: 7, fieldName: '全名' },
            shortName: { recordId: 'folio-service-freeze', kind: 'entities', version: 7, fieldName: '简称' },
          },
          selectionIssues: [], resolvedAt: '2026-09-20T00:00:00.000Z',
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const app = await createTestApp(repository, {
      renderPdf,
      sessionCookieName: 'test_session',
      folioApiBaseUrl: 'http://127.0.0.1:9999',
      folioServiceToken: 'test-token',
      folioFetch,
    })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const exportId = 'export-freeze-batch-0001'
    const draft = buildExportDraft({ serviceCompanyId: provision.record.id, pickupServiceCompanyId: provision.record.id, deliveryServiceCompanyId: provision.record.id })

    const capture = await agent.post('/api/folio-document-snapshots').send({ draft, sources: [{ sourceTable: 'service_companies', sourceRecordId: provision.record.id }] }).expect(200)
    expect(capture.body.snapshots).toEqual([expect.objectContaining({
      sourceRecordId: provision.record.id,
      fields: { name: '冻结主体', shortName: '冻结' },
      fieldRefs: expect.objectContaining({ name: expect.objectContaining({ version: 7 }) }),
    })])
    folioFetch.mockClear()

    await agent.post('/api/document-export/pdf/pickup').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(200)

    expect(folioFetch).toHaveBeenCalledTimes(1)
    expect(renderPdf.mock.calls.map(call => call[0].pickupDocument.serviceCompanyName)).toEqual(['冻结主体', '冻结主体'])
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const evidence = db.prepare('select actor_user_id, folio_snapshots_json, resolved_json from document_export_evidence where export_id = ?').get(exportId) as { actor_user_id: string; folio_snapshots_json: string; resolved_json: string }
    const files = db.prepare('select side from document_export_file_evidence where export_id = ? order by side').all(exportId) as Array<{ side: string }>
    db.close()
    expect(evidence.actor_user_id).toBe(repository.getUserByUsername(adminUsername)?.id)
    expect(JSON.parse(evidence.folio_snapshots_json)).toEqual([expect.objectContaining({ sourceRecordId: provision.record.id, fieldRefs: expect.objectContaining({ name: expect.objectContaining({ version: 7 }) }) })])
    expect(JSON.parse(evidence.resolved_json).pickupDocument.serviceCompanyName).toBe('冻结主体')
    expect(files).toEqual([{ side: 'delivery' }, { side: 'pickup' }])
    repository.setFolioAvailability('serviceCompanies', provision.record.id, 'archived', { name: 'folio-service-freeze', shortName: 'folio-service-freeze' })
    await agent.post('/api/document-export/pdf/pickup').send({ draft, exportId, signatureLayers: { pickup: [], delivery: [] } }).expect(403)
    expect(renderPdf).toHaveBeenCalledTimes(2)
  })

  it('exports exact image-bearing stored evidence and preserves raw PDF conflicts and actor isolation', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
    const user = repository.createUser({ username: 'evidence-image-user', name: 'Synthetic image user', role: 'admin' })
    const company = repository.createRecord('serviceCompanies', { name: 'Synthetic image company', shortName: 'Synthetic', stamp: { name: 'Synthetic stamp', imageData: imageUrl, documentSides: ['pickup', 'delivery'] } })
    const preset = repository.listSigningPresets(user).find(record => record.serviceCompanyId === company.id)!
    const layer = { id: 'synthetic-image', presetId: preset.id, kind: 'stamp', name: 'Synthetic stamp', imageUrl, x: 12, y: 13, width: 30, height: 30, rotation: 17 }
    const payload = { exportId: 'evidence-api-image-batch-01', draft: buildExportDraft({ serviceCompanyId: company.id }), signatureLayers: { pickup: [layer], delivery: [layer] } }
    const pdf = Buffer.from('%PDF-1.4 synthetic image API output')
    const renderPdf = vi.fn<PdfRenderer>(async () => pdf)
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    await request(app).post('/api/document-export/pdf/pickup').send(payload).expect(401)
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: user.username, password: initialPasswordFor(user.username) }).expect(200)
    const pickup = await agent.post('/api/document-export/pdf/pickup').send(payload).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send(payload).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 0 }).expect(200)
    await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 99 }).expect(400)
    expect(renderPdf).toHaveBeenCalledTimes(3)
    expect(renderPdf.mock.calls[1][0]).toEqual(renderPdf.mock.calls[0][0])
    expect(JSON.stringify(renderPdf.mock.calls[1][0])).toContain(imageUrl)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(1)
      expect(db.prepare('select storage_format from document_export_evidence').get()?.storage_format).toBe(1)
      expect(db.prepare("select filename, byte_length, sha256 from document_export_file_evidence where side = 'pickup'").get()).toEqual({
        filename: attachmentFilename(pickup), byte_length: pdf.length, sha256: createHash('sha256').update(pdf).digest('hex'),
      })
    } finally { db.close() }
    await agent.post('/api/document-export/pdf/pickup').send({ ...payload, draft: { ...payload.draft, pickupNotes: 'changed' } }).expect(409)
    repository.createUser({ username: 'evidence-other', name: 'Synthetic other actor', role: 'admin' })
    const other = request.agent(app)
    await other.post('/api/auth/login').send({ username: 'evidence-other', password: initialPasswordFor('evidence-other') }).expect(200)
    await other.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    expect(renderPdf).toHaveBeenCalledTimes(3)
    renderPdf.mockResolvedValueOnce(Buffer.from('%PDF-1.4 different raw bytes'))
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    const corrupt = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try { corrupt.exec("update document_export_evidence set draft_json = '{}'") } finally { corrupt.close() }
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(409)
    expect(renderPdf).toHaveBeenCalledTimes(4)
  })

  it('does not save deduplicated evidence after render failure', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const renderPdf = vi.fn<PdfRenderer>(async () => { throw new Error('Synthetic render failure') })
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const payload = { exportId: 'evidence-api-failed-batch-01', draft: buildExportDraft(), signatureLayers: { pickup: [], delivery: [] } }
    await agent.post('/api/document-export/pdf/pickup').send(payload).expect(500)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(0)
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(0)
    } finally { db.close() }
  })

  it.each(['customer', 'role', 'module'] as const)('rejects real %s revocation during rendering before saving evidence', async reason => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    const customer = repository.provisionFolioRecord('customers', 'folio-evidence-customer', {
      name: 'Synthetic evidence customer', shortName: 'Synthetic', pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny',
    }, { name: 'folio-evidence-customer', shortName: 'folio-evidence-customer' }).record
    repository.activateFolioRecord('customers', customer.id)
    const user = repository.createUser({ username: 'evidence-revoked', name: 'Synthetic revoked user', role: reason === 'role' ? 'admin' : 'user', customerIds: reason === 'role' ? [] : [customer.id] })
    setFormDeskAuthUserId(user.username, 'evidence-revoked-auth')
    const renderPdf = vi.fn<PdfRenderer>(async () => {
      if (reason === 'module') {
        repository.setUserPermissionOverridesByAuthUserId('evidence-revoked-auth', { allow: [], deny: ['formdesk.document.exportPdf'] }, { actorAuthUserId: 'synthetic-administrator' })
      } else {
        repository.updateUser(user.id, { ...user, role: 'user', customerIds: [] })
      }
      return Buffer.from('%PDF-1.4 synthetic revoked')
    })
    const folioFetch = vi.fn(async () => new Response(JSON.stringify({ snapshots: [{
      sourceTable: 'customers', sourceRecordId: customer.id, managed: true, selectable: true,
      fields: { name: customer.name, shortName: customer.shortName }, revisions: [], selectionIssues: [], resolvedAt: '2026-10-15T00:00:00Z',
      fieldRefs: {
        name: { recordId: 'folio-evidence-customer', kind: 'customers', version: 1, fieldName: '集团名称' },
        shortName: { recordId: 'folio-evidence-customer', kind: 'customers', version: 1, fieldName: '简称' },
      },
    }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session', folioApiBaseUrl: 'http://127.0.0.1:9999', folioServiceToken: 'fixture-only', folioFetch })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: user.username, password: initialPasswordFor(user.username) }).expect(200)
    await agent.post('/api/document-export/pdf/pickup').send({ exportId: 'evidence-revoked-during-render', draft: buildExportDraft({ customerId: customer.id }), signatureLayers: { pickup: [], delivery: [] } }).expect(403)
    expect(renderPdf).toHaveBeenCalledTimes(1)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(0)
      expect(db.prepare('select count(*) as total from document_export_image_assets').get()?.total).toBe(0)
    } finally { db.close() }
  })

  it('reuses the authorized winning evidence when two exports finish their initial renders together', async () => {
    repository.close()
    repository = createRepository({ sqlitePath: join(tempDir, 'test.sqlite'), initialPasswordProvider: initialPasswordFor, evidenceDeduplicationEnabled: true })
    let release!: () => void
    const barrier = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Both initial renders did not enter the race')), 2000)
      release = () => { clearTimeout(timer); resolve() }
    })
    let renders = 0
    const renderPdf = vi.fn<PdfRenderer>(async () => {
      renders += 1
      if (renders === 2) release()
      if (renders <= 2) await barrier
      return Buffer.from('%PDF-1.4 stable synthetic race')
    })
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const payload = { exportId: 'evidence-api-race-batch-01', draft: buildExportDraft(), signatureLayers: { pickup: [], delivery: [] } }
    const create = vi.spyOn(repository, 'createDocumentExportEvidence')
    const responses = await Promise.all([0, 1].map(() => agent.post('/api/document-export/pdf/pickup').send(payload)))
    expect(responses.map(response => response.status)).toEqual([200, 200])
    expect(create.mock.results.map(result => result.value.created)).toEqual([true, false])
    expect(renderPdf).toHaveBeenCalledTimes(3)
    const db = new DatabaseSync(join(tempDir, 'test.sqlite'))
    try {
      expect(db.prepare('select count(*) as total from document_export_evidence').get()?.total).toBe(1)
      expect(db.prepare('select count(*) as total from document_export_file_evidence').get()?.total).toBe(1)
    } finally { db.close(); create.mockRestore() }
  })

  it('enforces product contract requirements on the PDF export API', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const noContractProduct = repository.createRecord('products', {
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '5kg/箱',
      unit: '箱',
      requiresContract: false,
    })

    await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({ upstreamContractNumber: '' }),
    }).expect(400, { message: '该产品制单时必须填写合同编号' })

    const noContractResponse = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        productId: noContractProduct.id,
        upstreamContractNumber: '',
      }),
    }).expect(200)

    expect(noContractResponse.headers['content-type']).toBe('application/pdf')
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        pickupDocument: expect.objectContaining({ contractNumber: '/', contractRequired: false }),
      }),
      'pickup',
    )

    const noContractLineItem: DraftFormValues['lineItems'][number] = {
      productId: noContractProduct.id,
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '15吨',
      deliveryTonnage: '15吨',
      pickupQuantity: '900',
      deliveryQuantity: '900',
      shipmentQuantity: '900',
      batch: '20260101 100 袋',
      pickupNotes: '',
    }

    await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        productId: noContractProduct.id,
        upstreamContractNumber: '',
        lineItems: [
          noContractLineItem,
          { ...noContractLineItem, productId: 'product-sample' },
        ],
      }),
    }).expect(400, { message: '该产品制单时必须填写合同编号' })

    expect(renderPdf).toHaveBeenCalledTimes(1)
  })

  it('names pickup PDF exports with document type, service company short name, origin, and pickup date', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
      }),
    })

    expect(response.status).toBe(200)
    expect(attachmentFilename(response)).toBe('提货单-南京恒伟-天津-2026-04-27.pdf')
  })

  it('names delivery PDF exports with document type, service company short name, destination, and arrival date', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/delivery').send({
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
      }),
    })

    expect(response.status).toBe(200)
    expect(attachmentFilename(response)).toBe('送货单-恒伟实创-武汉-2026-04-28.pdf')
  })

  it('exports same-destination delivery PDFs with distinct indexed vehicle filenames', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const payload = {
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
        lineItems: [
          {
            productId: 'product-sample',
            vehicleNumber: '沪A12345',
            vehicleType: '冷藏车',
            driverName: '李强',
            driverPhone: '13700000000',
            driverIdCard: '310101199001011234',
            pickupTonnage: '16吨',
            deliveryTonnage: '16吨',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: '第一车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000001',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '上午收货',
          } as DraftFormValues['lineItems'][number],
          {
            productId: 'product-sample',
            vehicleNumber: '苏B54321',
            vehicleType: '厢式车',
            driverName: '王强',
            driverPhone: '13700000001',
            driverIdCard: '310101199001011235',
            pickupTonnage: '14吨',
            deliveryTonnage: '14吨',
            pickupQuantity: '875',
            deliveryQuantity: '875',
            shipmentQuantity: '875',
            batch: '第二车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000002',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '下午收货',
          } as DraftFormValues['lineItems'][number],
        ],
      }),
    }
    const firstResponse = await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 0 })
    const secondResponse = await agent.post('/api/document-export/pdf/delivery').send({ ...payload, deliveryIndex: 1 })

    expect(firstResponse.status).toBe(200)
    expect(secondResponse.status).toBe(200)
    expect(firstResponse.headers['x-formdesk-delivery-index']).toBe('0')
    expect(secondResponse.headers['x-formdesk-delivery-index']).toBe('1')
    expect(attachmentFilename(firstResponse)).toBe('送货单-恒伟实创-苏州-车1-沪A12345-2026-04-28.pdf')
    expect(attachmentFilename(secondResponse)).toBe('送货单-恒伟实创-苏州-车2-苏B54321-2026-04-28.pdf')
    expect(attachmentFilename(firstResponse)).not.toBe(attachmentFilename(secondResponse))
    expect(renderPdf).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          vehicleNumber: '沪A12345',
          vehicleType: '冷藏车',
          driverName: '李强',
          deliveryQuantity: '1000',
          totalShipmentQuantity: '1000',
        }),
      }),
      'delivery',
    )
    expect(renderPdf).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          vehicleNumber: '苏B54321',
          vehicleType: '厢式车',
          driverName: '王强',
          deliveryQuantity: '875',
          destinationName: '苏州',
          receiverWarehouseName: '苏州冷链仓',
          totalShipmentQuantity: '875',
        }),
      }),
      'delivery',
    )
  })

  it('exports all explicitly grouped goods for one vehicle in one indexed delivery PDF', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const sharedVehicle = {
      vehicleKey: 'vehicle-hu-a-12345',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '16吨',
      deliveryTonnage: '16吨',
      pickupNotes: '随货 COA',
      destinationName: '苏州',
      receiverWarehouseName: '苏州冷链仓',
      receiverName: '苏州收货人',
      receiverPhone: '13900000001',
      receiverAddress: '苏州市冷链园',
      customerReceivingTime: '上午收货',
    }
    const response = await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        lineItems: [
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: 'A-1；A-2',
          },
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '500',
            deliveryQuantity: '500',
            shipmentQuantity: '500',
            batch: 'A-3\nA-4',
          },
        ],
      }),
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryDocuments: [
          expect.objectContaining({
            totalShipmentQuantity: '1500',
            vehicleNumber: '沪A12345',
            lineItems: expect.arrayContaining([
              expect.objectContaining({ batch: 'A-1；A-2' }),
              expect.objectContaining({ batch: 'A-3\nA-4' }),
            ]),
          }),
        ],
      }),
      'delivery',
    )
  })

  it('rejects an export when grouped goods disagree on shared vehicle fields', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const sharedVehicle = {
      vehicleKey: 'vehicle-a',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '16吨',
      deliveryTonnage: '16吨',
      pickupNotes: '',
    }

    await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        lineItems: [
          {
            ...sharedVehicle,
            productId: 'product-sample',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: 'A-1',
            pickupNotes: '',
          },
          {
            ...sharedVehicle,
            productId: 'product-sample',
            vehicleNumber: '沪A54321',
            pickupQuantity: '500',
            deliveryQuantity: '500',
            shipmentQuantity: '500',
            batch: 'A-2',
            pickupNotes: '',
          },
        ],
      }),
    }).expect(400, { message: '同一车辆的共同字段不一致：车号' })

    expect(renderPdf).not.toHaveBeenCalled()
  })

  it('does not expose the retired ZIP bundle export route', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    await agent.post('/api/document-export/pdf-bundle').send({
      draft: buildExportDraft(),
      expectedDeliveryCount: 1,
      signatureLayers: { pickup: [], delivery: [] },
    }).expect(404, { message: '接口不存在' })
    expect(renderPdf).not.toHaveBeenCalled()
  })

  it('bounds and sanitizes an indexed delivery vehicle segment in the export filename', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/delivery').send({
      deliveryIndex: 0,
      draft: buildExportDraft({
        pickupServiceCompanyId: 'service-nanjing-hengwei',
        deliveryServiceCompanyId: 'service-hengwei-shichuang',
        lineItems: [
          {
            productId: 'product-sample',
            vehicleNumber: '沪A/?:*?"<>|'.repeat(10),
            vehicleType: '冷藏车',
            driverName: '李强',
            driverPhone: '13700000000',
            driverIdCard: '310101199001011234',
            pickupTonnage: '30吨',
            deliveryTonnage: '30吨',
            pickupQuantity: '1000',
            deliveryQuantity: '1000',
            shipmentQuantity: '1000',
            batch: '第一车批次',
            pickupNotes: '',
            destinationName: '苏州',
            receiverWarehouseName: '苏州冷链仓',
            receiverName: '苏州收货人',
            receiverPhone: '13900000001',
            receiverAddress: '苏州市冷链园',
            customerReceivingTime: '上午收货',
          },
        ],
      }),
    })

    const filename = attachmentFilename(response)
    const vehicleSegment = filename.split('-')[4]

    expect(response.status).toBe(200)
    expect(vehicleSegment).toBe('沪A_沪A_沪A_沪A_沪A_沪A_沪A_沪A_')
    expect(Array.from(vehicleSegment)).toHaveLength(24)
    expect(filename).not.toMatch(/[\\/:*?"<>|]/)
    expect(response.headers['content-disposition'].length).toBeLessThan(400)
  })

  it('sanitizes export PDF filename parts and uses fallbacks for missing parts', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: buildExportDraft({
        serviceCompanyId: 'unknown-service-company',
        pickupServiceCompanyId: '',
        originName: '天/津:港',
        destinationName: '',
        pickupDate: '',
      }),
    })

    expect(response.status).toBe(200)
    expect(attachmentFilename(response)).toBe('提货单-未填抬头-天_津_港-未填日期.pdf')
  })

  it('applies service-company linked stamp presets during temporary PDF export', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })
    const bootstrap = await agent.get('/api/bootstrap')
    const giverny = bootstrap.body.masterData.serviceCompanies.find(
      (company: { shortName: string }) => company.shortName === '吉维尼',
    )
    const customerId = bootstrap.body.masterData.customers[0].id
    const productId = bootstrap.body.masterData.products[0].id

    const draft = {
      serviceCompanyId: giverny.id,
      customerId,
      productId,
      upstreamCompanyName: '星双耀食品供应链有限公司',
      pickupWarehouseName: '天津仓',
      originName: '天津',
      destinationName: '武汉',
      receiverWarehouseName: '武汉冷链仓',
      receiverName: '王丽',
      receiverPhone: '13900000000',
      receiverAddress: '武汉市东西湖区冷链物流园',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupDate: '2026-04-27',
      shippingDate: '2026-04-27',
      arrivalDate: '2026-04-28',
      fillDate: '2026-04-27',
      pickupTonnage: '30吨',
      shipmentQuantity: '1875',
      batch: '20260101 100 袋',
      upstreamContractNumber: 'UP-001',
      downstreamContractNumber: 'DOWN-001',
      customerReceivingTime: '上午收货',
      pickupNotes: '',
      deliveryNotes: '',
      lineItems: [],
    }
    const response = await agent.post('/api/document-export/pdf/delivery').send({
      draft,
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        deliveryDocument: expect.objectContaining({
          signatureLayers: expect.objectContaining({
            delivery: [expect.objectContaining({ name: '吉维尼业务章' })],
          }),
        }),
      }),
      'delivery',
    )

    renderPdf.mockClear()
    const disabledResponse = await agent.post('/api/document-export/pdf/delivery').send({
      draft: { ...draft, deliveryStampEnabled: false },
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(disabledResponse.status).toBe(200)
    expect(renderPdf.mock.calls[0][0].deliveryDocument.signatureLayers.delivery)
      .not.toContainEqual(expect.objectContaining({ kind: 'stamp' }))
  })

  it('applies the logged-in account signature during temporary PDF export', async () => {
    const renderPdf = vi.fn(async () => Buffer.from('%PDF-1.4 fake'))
    const app = await createTestApp(repository, { renderPdf, sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') })
    const bootstrap = await agent.get('/api/bootstrap')
    const customerId = bootstrap.body.masterData.customers[0].id
    const serviceCompanyId = bootstrap.body.masterData.serviceCompanies[0].id
    const productId = bootstrap.body.masterData.products[0].id

    const response = await agent.post('/api/document-export/pdf/pickup').send({
      draft: {
        serviceCompanyId,
        customerId,
        productId,
        upstreamCompanyName: '星双耀食品供应链有限公司',
        pickupWarehouseName: '天津仓',
        originName: '天津',
        destinationName: '武汉',
        receiverWarehouseName: '武汉冷链仓',
        receiverName: '王丽',
        receiverPhone: '13900000000',
        receiverAddress: '武汉市东西湖区冷链物流园',
        vehicleNumber: '沪A12345',
        vehicleType: '冷藏车',
        driverName: '李强',
        driverPhone: '13700000000',
        driverIdCard: '310101199001011234',
        pickupDate: '2026-04-27',
        shippingDate: '2026-04-27',
        arrivalDate: '2026-04-28',
        fillDate: '2026-04-27',
        pickupTonnage: '30吨',
        shipmentQuantity: '1875',
        batch: '20260101 100 袋',
        upstreamContractNumber: 'UP-001',
        downstreamContractNumber: 'DOWN-001',
        customerReceivingTime: '上午收货',
        pickupNotes: '',
        deliveryNotes: '',
        lineItems: [],
      },
      signatureLayers: { pickup: [], delivery: [] },
    })

    expect(response.status).toBe(200)
    expect(renderPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        pickupDocument: expect.objectContaining({
          signatureLayers: expect.objectContaining({
            pickup: expect.arrayContaining([
              expect.objectContaining({
                kind: 'signature',
                name: '李子钊签名',
                imageUrl: expect.stringMatching(/^data:image\/png;base64,/),
              }),
            ]),
          }),
        }),
      }),
      'pickup',
    )
  })
})
