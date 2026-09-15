import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createHmac, pbkdf2Sync } from 'node:crypto'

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
  it('returns safe 500 errors for unexpected repository failures while preserving HttpError validation', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    vi.spyOn(repository, 'createRecord').mockImplementationOnce(() => {
      throw new Error('SQLITE_CONSTRAINT: /private/formdesk/customer.db')
    })
    const unexpected = await agent.post('/api/master-data/customers').send({ name: '安全回归客户' }).expect(500)
    expect(unexpected.body).toEqual({ message: 'FormDesk 服务暂时不可用，请稍后重试。' })

    vi.spyOn(repository, 'createRecord').mockImplementationOnce(() => {
      throw new HttpError(409, '客户名称已存在')
    })
    await agent.post('/api/master-data/customers').send({ name: '安全回归客户' }).expect(409, {
      message: '客户名称已存在',
    })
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

  it('enforces FormDesk permission overrides before protected API writes', async () => {
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, {
      internalPlatformToken: 'internal-secret',
      sessionCookieName: 'test_session',
    })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        deny: ['formdesk.masterData.products.write'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const response = await jessie
      .post('/api/master-data/products')
      .send({
        officialName: '无权限产品',
        aliasName: '无权限',
        specification: '1kg/箱',
        unit: '箱',
      })
      .expect(403)

    expect(response.body.message).toBe('无权访问该 FormDesk 功能')
    expect(repository.listRecords('products')).not.toContainEqual(
      expect.objectContaining({ officialName: '无权限产品' }),
    )
  })

  it('requires page permissions before direct FormDesk page API access', async () => {
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, {
      internalPlatformToken: 'internal-secret',
      sessionCookieName: 'test_session',
    })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        deny: ['formdesk.page.products'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)

    const readResponse = await jessie.get('/api/master-data/products').expect(403)
    expect(readResponse.body.message).toBe('无权访问该 FormDesk 功能')

    await jessie
      .post('/api/master-data/products')
      .send({
        officialName: '页面无权限产品',
        aliasName: '页面无权限',
        specification: '1kg/箱',
        unit: '箱',
      })
      .expect(403)
    expect(repository.listRecords('products')).not.toContainEqual(
      expect.objectContaining({ officialName: '页面无权限产品' }),
    )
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

  it('gives PassAuth platform administrators locked FormDesk administrator access', async () => {
    setFormDeskAuthUserId('jessie', 'auth-user-jessie')
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      internalPlatformToken: 'internal-secret',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-jessie',
        moduleKey: 'formdesk',
        username: 'jessie',
        isPlatformAdmin: true,
      }),
    })

    await request(app)
      .put('/internal/platform/users/auth-user-jessie/permission-overrides')
      .set('X-Trada-Internal-Token', 'internal-secret')
      .send({
        deny: ['formdesk.masterData.products.write'],
        actorAuthUserId: 'auth-user-admin',
      })
      .expect(200)

    const bootstrap = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_test=allowed-session').expect(200)

    expect(bootstrap.body.currentUser.modulePermissions).toMatchObject({
      locked: true,
      role: 'admin',
    })
    expect(bootstrap.body.currentUser.role).toBe('admin')
    expect(bootstrap.body.currentUser.modulePermissions.effectivePermissionKeys).toContain(
      'formdesk.masterData.products.write',
    )

    const customers = await request(app)
      .get('/api/master-data/customers')
      .set('Cookie', 'passauth_test=allowed-session')
      .expect(200)
    expect(customers.body.length).toBe(bootstrap.body.masterData.customers.length)

    await request(app)
      .post('/api/master-data/products')
      .set('Cookie', 'passauth_test=allowed-session')
      .send({
        officialName: '平台管理员可维护产品',
        aliasName: '平台管理员产品',
        specification: '1kg/箱',
        unit: '箱',
      })
      .expect(201)

    await request(app)
      .post('/api/signing-presets')
      .set('Cookie', 'passauth_test=allowed-session')
      .send({
        kind: 'stamp',
        name: '平台管理员图章',
        imageData: 'data:image/png;base64,c3RhbXA=',
        serviceCompanyId: '',
      })
      .expect(201)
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

  it('returns 304 for unchanged bootstrap and a new ETag after bootstrap data changes', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const firstBootstrap = await agent.get('/api/bootstrap').expect(200)
    const firstEtag = firstBootstrap.headers.etag

    expect(firstEtag).toMatch(/^"bootstrap-[a-f0-9]{64}"$/)
    expect(firstBootstrap.body.masterData.upstreamCompanies).toEqual(expect.any(Array))

    const unchanged = await agent.get('/api/bootstrap').set('If-None-Match', firstEtag).expect(304)

    expect(unchanged.headers.etag).toBe(firstEtag)
    expect(unchanged.text).toBe('')

    await agent
      .post('/api/master-data/upstreamCompanies')
      .send({ name: '缓存测试上游', shortName: '缓存测试' })
      .expect(201)

    const changed = await agent.get('/api/bootstrap').set('If-None-Match', firstEtag).expect(200)

    expect(changed.headers.etag).toMatch(/^"bootstrap-[a-f0-9]{64}"$/)
    expect(changed.headers.etag).not.toBe(firstEtag)
    expect(changed.body.masterData.upstreamCompanies).toContainEqual(
      expect.objectContaining({ name: '缓存测试上游', shortName: '缓存测试' }),
    )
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

  it('requires login, then exposes deletable shared master data including contracts', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const anonymous = await request(app).get('/api/bootstrap')

    expect(anonymous.status).toBe(401)

    const agent = request.agent(app)
    const login = await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    expect(login.status).toBe(200)

    const createdCustomer = await agent
      .post('/api/master-data/customers')
      .send({ name: '测试客户有限公司', shortName: '测试客户' })
    const createdUpstreamCompany = await agent
      .post('/api/master-data/upstreamCompanies')
      .send({ name: '上游测试食品有限公司', shortName: '上游测试' })
    const createdContract = await agent
      .post('/api/master-data/contracts')
      .send({
        customerId: createdCustomer.body.id,
        contractNumber: 'UP-2026-001',
        contractType: 'upstream',
        description: '采购合同',
      })

    expect(createdCustomer.status).toBe(201)
    expect(createdUpstreamCompany.status).toBe(201)
    expect(createdContract.status).toBe(201)

    const bootstrap = await agent.get('/api/bootstrap')

    expect(bootstrap.body.masterData.customers).toContainEqual(
      expect.objectContaining({ name: '测试客户有限公司' }),
    )
    expect(bootstrap.body.masterData.upstreamCompanies).toContainEqual(
      expect.objectContaining({ name: '星双耀食品供应链有限公司', shortName: '星双耀' }),
    )
    expect(bootstrap.body.masterData.upstreamCompanies).toContainEqual(
      expect.objectContaining({ name: '上游测试食品有限公司', shortName: '上游测试' }),
    )
    expect(bootstrap.body.masterData.contracts).toContainEqual(
      expect.objectContaining({ contractNumber: 'UP-2026-001', contractType: 'upstream' }),
    )
    expect(bootstrap.body.masterData.serviceCompanies.length).toBeGreaterThan(0)
    expect(bootstrap.body.masterData.products.length).toBeGreaterThan(0)
    expect(bootstrap.body.masterData.warehouses.length).toBeGreaterThan(0)
    expect(bootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({ kind: 'stamp', name: '默认图章', isDefault: true }),
    )
    const givernyServiceCompany = bootstrap.body.masterData.serviceCompanies.find(
      (company: { shortName: string }) => company.shortName === '吉维尼',
    )

    expect(givernyServiceCompany).toEqual(
      expect.objectContaining({ name: '吉维尼（上海）实业发展有限公司' }),
    )
    expect(bootstrap.body.masterData.serviceCompanies).toContainEqual(
      expect.objectContaining({
        name: '恒伟实创（上海）食品科技有限公司',
        shortName: '恒伟实创',
      }),
    )
    expect(bootstrap.body.signingPresets).toContainEqual(
      expect.objectContaining({
        kind: 'stamp',
        name: '吉维尼业务章',
        serviceCompanyId: givernyServiceCompany.id,
        imageData: expect.stringMatching(/^data:image\/png;base64,/),
      }),
    )
    expect(bootstrap.body.masterData.warehouses[0]).toEqual(
      expect.objectContaining({
        customerId: expect.any(String),
        destinationName: expect.any(String),
        warehouseName: bootstrap.body.masterData.warehouses[0].destinationName,
        receiverName: expect.any(String),
        receiverPhone: expect.any(String),
        receiverAddress: expect.any(String),
      }),
    )

    const createdWarehouse = await agent.post('/api/master-data/warehouses').send({
      customerId: bootstrap.body.masterData.customers[0].id,
      destinationName: '徐州',
      warehouseName: '徐州',
      receiverName: '塔斯汀单证室',
      receiverPhone: '19306220816',
      receiverAddress: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
    })

    expect(createdWarehouse.status).toBe(201)

    const updatedCustomer = await agent
      .put(`/api/master-data/customers/${createdCustomer.body.id}`)
      .send({ name: '测试客户有限公司', shortName: '测试客户新' })
    const updatedWarehouse = await agent.put(`/api/master-data/warehouses/${createdWarehouse.body.id}`).send({
      customerId: bootstrap.body.masterData.customers[0].id,
      destinationName: '徐州',
      warehouseName: '徐州',
      receiverName: '塔斯汀单证室',
      receiverPhone: '19999999999',
      receiverAddress: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
    })

    expect(updatedCustomer.status).toBe(200)
    expect(updatedCustomer.body.shortName).toBe('测试客户新')
    expect(updatedWarehouse.status).toBe(200)
    expect(updatedWarehouse.body.receiverPhone).toBe('19999999999')

    const deletedCustomer = await agent.delete(`/api/master-data/customers/${createdCustomer.body.id}`)
    const deletedUpstreamCompany = await agent.delete(
      `/api/master-data/upstreamCompanies/${createdUpstreamCompany.body.id}`,
    )
    const deletedContract = await agent.delete(`/api/master-data/contracts/${createdContract.body.id}`)
    const deletedWarehouse = await agent.delete(`/api/master-data/warehouses/${createdWarehouse.body.id}`)
    const nextBootstrap = await agent.get('/api/bootstrap')

    expect(deletedCustomer.status).toBe(204)
    expect(deletedUpstreamCompany.status).toBe(204)
    expect(deletedContract.status).toBe(204)
    expect(deletedWarehouse.status).toBe(204)
    expect(nextBootstrap.body.masterData.customers).not.toContainEqual(
      expect.objectContaining({ id: createdCustomer.body.id }),
    )
    expect(nextBootstrap.body.masterData.upstreamCompanies).not.toContainEqual(
      expect.objectContaining({ id: createdUpstreamCompany.body.id }),
    )
    expect(nextBootstrap.body.masterData.contracts).not.toContainEqual(
      expect.objectContaining({ id: createdContract.body.id }),
    )
    expect(nextBootstrap.body.masterData.warehouses).not.toContainEqual(
      expect.objectContaining({ id: createdWarehouse.body.id }),
    )
  })

  it('binds operator defaults and customer data to permissions while exposing only scoped warehouses', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const adminUser = repository.getUserByUsername(adminUsername)
    const tastientCustomer = repository
      .listMasterData(adminUser ?? undefined)
      .customers.find((customer) => customer.shortName === '塔斯汀')
    const zhengxinCustomer = repository
      .listMasterData(adminUser ?? undefined)
      .customers.find((customer) => customer.shortName === '正新')

    expect(adminUser).toBeTruthy()
    expect(tastientCustomer).toBeTruthy()
    expect(zhengxinCustomer).toBeTruthy()
    const zhengxinWarehouse = repository.createRecord(
      'warehouses',
      {
        customerId: zhengxinCustomer!.id,
        destinationName: '郑州正新仓',
        warehouseName: '郑州正新仓',
        receiverName: '正新收货组',
        receiverPhone: '13800138000',
        receiverAddress: '河南省郑州市正新冷链园',
      },
      adminUser ?? undefined,
    )

    const jessie = request.agent(app)
    const jessieLogin = await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') })
    expect(jessieLogin.status).toBe(200)

    const jessieBootstrap = await jessie.get('/api/bootstrap')
    expect(jessieBootstrap.body.documentDefaults.operatorName).toBe('Jessie')
    expect(jessieBootstrap.body.currentUser.signatureImage).toMatch(/^data:image\/png;base64,/)
    expect(jessieBootstrap.body.masterData.customers).toEqual([
      expect.objectContaining({ shortName: '塔斯汀' }),
    ])
    expect(jessieBootstrap.body.masterData.customers).not.toContainEqual(
      expect.objectContaining({ shortName: '正新' }),
    )
    expect(jessieBootstrap.body.masterData.serviceCompanies).toEqual([
      expect.objectContaining({ shortName: '吉维尼' }),
    ])
    expect(jessieBootstrap.body.masterData.serviceCompanies).not.toContainEqual(
      expect.objectContaining({ shortName: '南京恒伟' }),
    )
    expect(jessieBootstrap.body.masterData.serviceCompanies).not.toContainEqual(
      expect.objectContaining({ shortName: '恒伟实创' }),
    )
    expect(jessieBootstrap.body.masterData.warehouses).not.toContainEqual(
      expect.objectContaining({ id: zhengxinWarehouse.id, customerId: zhengxinCustomer!.id }),
    )
    expect(
      jessieBootstrap.body.masterData.warehouses.every(
        (warehouse: { customerId: string }) => warehouse.customerId === tastientCustomer!.id,
      ),
    ).toBe(true)
    const nanjingHengwei = repository.listMasterData().serviceCompanies.find(
      (company) => company.shortName === '南京恒伟',
    )
    expect(nanjingHengwei).toBeDefined()

    const forbiddenServiceCompanyUpdate = await jessie
      .put(`/api/master-data/serviceCompanies/${nanjingHengwei?.id}`)
      .send({ name: '南京恒伟供应链管理有限公司', shortName: '南京恒伟' })

    expect(forbiddenServiceCompanyUpdate.status).toBe(403)

    const lizizhao = request.agent(app)
    const lizizhaoLogin = await lizizhao.post('/api/auth/login').send({
      username: 'lizizhao',
      password: initialPasswordFor('lizizhao'),
    })
    expect(lizizhaoLogin.status).toBe(200)

    const lizizhaoBootstrap = await lizizhao.get('/api/bootstrap')
    expect(lizizhaoBootstrap.body.documentDefaults.operatorName).toBe('李子钊')
    expect(lizizhaoBootstrap.body.currentUser.signatureImage).toMatch(/^data:image\/png;base64,/)
    expect(lizizhaoBootstrap.body.masterData.customers).toEqual([
      expect.objectContaining({ shortName: '正新' }),
    ])
    expect(lizizhaoBootstrap.body.masterData.customers).not.toContainEqual(
      expect.objectContaining({ shortName: '塔斯汀' }),
    )
    expect(lizizhaoBootstrap.body.masterData.serviceCompanies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ shortName: '南京恒伟' }),
        expect.objectContaining({ shortName: '恒伟实创' }),
      ]),
    )
    expect(lizizhaoBootstrap.body.masterData.serviceCompanies).not.toContainEqual(
      expect.objectContaining({ shortName: '吉维尼' }),
    )
    expect(lizizhaoBootstrap.body.masterData.warehouses).toEqual([
      expect.objectContaining({ id: zhengxinWarehouse.id, customerId: zhengxinCustomer!.id }),
    ])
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

  it('lets an operator create a customer that is visible to themselves and admins only by default', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    const tastientCustomer = bootstrap.body.masterData.customers.find(
      (customer: { shortName: string }) => customer.shortName === '塔斯汀',
    )

    repository.createUser({
      username: 'no-customer',
      name: '无客户权限账号',
      role: 'user',
      customerIds: [],
    })

    const operator = request.agent(app)
    await operator
      .post('/api/auth/login')
      .send({ username: 'no-customer', password: initialPasswordFor('no-customer') })
      .expect(200)
    const operatorBootstrap = await operator.get('/api/bootstrap').expect(200)

    expect(operatorBootstrap.body.currentUser.customerIds).toEqual([])
    expect(operatorBootstrap.body.masterData.customers).toEqual([])

    await operator
      .post('/api/master-data/contracts')
      .send({
        customerId: tastientCustomer.id,
        contractNumber: 'NO-CUSTOMER-2026-001',
        contractType: 'downstream',
        description: '无权限合同',
      })
      .expect(403)

    const createdCustomer = await operator
      .post('/api/master-data/customers')
      .send({ name: '自授权客户有限公司', shortName: '自授权' })
      .expect(201)

    const afterCreate = await operator.get('/api/bootstrap').expect(200)
    expect(afterCreate.body.currentUser.customerIds).toEqual([createdCustomer.body.id])
    expect(afterCreate.body.masterData.customers).toEqual([
      expect.objectContaining({ id: createdCustomer.body.id, name: '自授权客户有限公司' }),
    ])
    expect(afterCreate.body.masterData.customers).not.toContainEqual(
      expect.objectContaining({ id: tastientCustomer.id }),
    )

    const jessie = request.agent(app)
    await jessie.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const jessieBootstrap = await jessie.get('/api/bootstrap').expect(200)
    expect(jessieBootstrap.body.masterData.customers).not.toContainEqual(
      expect.objectContaining({ id: createdCustomer.body.id }),
    )

    const adminAfterCreate = await admin.get('/api/bootstrap').expect(200)
    expect(adminAfterCreate.body.masterData.customers).toContainEqual(
      expect.objectContaining({ id: createdCustomer.body.id, name: '自授权客户有限公司' }),
    )
  })

  it('rejects same-name customers and tells operators to request admin permission', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    repository.createUser({
      username: 'operator-a',
      name: '操作员A',
      role: 'user',
      customerIds: [],
    })
    repository.createUser({
      username: 'operator-b',
      name: '操作员B',
      role: 'user',
      customerIds: [],
    })

    const operatorA = request.agent(app)
    await operatorA
      .post('/api/auth/login')
      .send({ username: 'operator-a', password: initialPasswordFor('operator-a') })
      .expect(200)
    const customerA = await operatorA
      .post('/api/master-data/customers')
      .send({ name: '同名客户有限公司', shortName: '同名客户' })
      .expect(201)

    const operatorB = request.agent(app)
    await operatorB
      .post('/api/auth/login')
      .send({ username: 'operator-b', password: initialPasswordFor('operator-b') })
      .expect(200)
    const duplicate = await operatorB
      .post('/api/master-data/customers')
      .send({ name: '同名客户有限公司', shortName: '同名客户' })
      .expect(409)

    const operatorABootstrap = await operatorA.get('/api/bootstrap').expect(200)
    expect(operatorABootstrap.body.masterData.customers).toEqual([
      expect.objectContaining({ id: customerA.body.id, name: '同名客户有限公司' }),
    ])

    const operatorBBootstrap = await operatorB.get('/api/bootstrap').expect(200)
    expect(duplicate.body.message).toBe('客户已存在，请联系管理员开通该客户权限')
    expect(operatorBBootstrap.body.masterData.customers).toEqual([])

    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const adminBootstrap = await admin.get('/api/bootstrap').expect(200)
    const sameNameCustomers = adminBootstrap.body.masterData.customers.filter(
      (customer: { name: string }) => customer.name === '同名客户有限公司',
    )

    expect(sameNameCustomers).toHaveLength(1)
    expect(sameNameCustomers).toContainEqual(expect.objectContaining({ id: customerA.body.id }))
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

  it('syncs eligible PassAuth users and enforces per-user subject and product visibility', async () => {
    setFormDeskAuthUserId('jessie', 'auth-jessie')
    setFormDeskAuthUserId('lizizhao', 'auth-lizizhao')
    let eligibleAccounts = [
      { authUserId: 'auth-jessie', username: 'jessie', name: 'Jessie PassAuth' },
      { authUserId: 'auth-lizizhao', username: 'lizizhao', name: '李子钊 PassAuth' },
    ]
    const app = await createTestApp(repository, {
      sessionCookieName: 'test_session',
      listAssignableUsers: async () => eligibleAccounts,
    })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)
    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    const subjectStamp = bootstrap.body.signingPresets.find(
      (preset: { kind: string; serviceCompanyId?: string }) => preset.kind === 'stamp' && preset.serviceCompanyId,
    )
    const subjectId = subjectStamp.serviceCompanyId as string
    const productId = bootstrap.body.masterData.products[0].id as string
    const jessie = repository.getUserByUsername('jessie')!
    const lizizhao = repository.getUserByUsername('lizizhao')!

    const initial = await admin.get('/api/master-data-visibility/products').expect(200)
    expect(initial.body.users).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: jessie.id, name: 'Jessie PassAuth' }),
      expect.objectContaining({ id: lizizhao.id, name: '李子钊 PassAuth' }),
    ]))

    await admin.put(`/api/master-data-visibility/products/${productId}`).send({ userIds: [jessie.id] }).expect(200)
    await admin.put(`/api/master-data-visibility/serviceCompanies/${subjectId}`).send({ userIds: [lizizhao.id] }).expect(200)

    const auditDb = new DatabaseSync(join(tempDir, 'test.sqlite'))
    const visibilityAudits = auditDb.prepare(
      `select actor_username as actorUsername, resource_type as resource, record_id as recordId,
              old_user_ids as oldUserIds, new_user_ids as newUserIds
       from master_data_visibility_audit_logs
       order by rowid asc`,
    ).all() as Array<{ actorUsername: string; resource: string; recordId: string; oldUserIds: string; newUserIds: string }>
    auditDb.close()
    expect(visibilityAudits).toEqual([
      expect.objectContaining({
        actorUsername: adminUsername,
        resource: 'products',
        recordId: productId,
        oldUserIds: JSON.stringify([jessie.id, lizizhao.id].sort()),
        newUserIds: JSON.stringify([jessie.id]),
      }),
      expect.objectContaining({ actorUsername: adminUsername, resource: 'serviceCompanies', recordId: subjectId, newUserIds: JSON.stringify([lizizhao.id]) }),
    ])

    const jessieAgent = request.agent(app)
    await jessieAgent.post('/api/auth/login').send({ username: 'jessie', password: initialPasswordFor('jessie') }).expect(200)
    const jessieBootstrap = await jessieAgent.get('/api/bootstrap').expect(200)
    expect(jessieBootstrap.body.masterData.products).toContainEqual(expect.objectContaining({ id: productId }))
    expect(jessieBootstrap.body.masterData.serviceCompanies).not.toContainEqual(expect.objectContaining({ id: subjectId }))
    expect(jessieBootstrap.body.signingPresets).not.toContainEqual(expect.objectContaining({ id: subjectStamp.id }))

    const lizizhaoAgent = request.agent(app)
    await lizizhaoAgent.post('/api/auth/login').send({ username: 'lizizhao', password: initialPasswordFor('lizizhao') }).expect(200)
    const lizizhaoBootstrap = await lizizhaoAgent.get('/api/bootstrap').expect(200)
    expect(lizizhaoBootstrap.body.masterData.products).not.toContainEqual(expect.objectContaining({ id: productId }))
    expect(lizizhaoBootstrap.body.masterData.serviceCompanies).toContainEqual(expect.objectContaining({ id: subjectId }))
    expect(lizizhaoBootstrap.body.signingPresets).toContainEqual(expect.objectContaining({ id: subjectStamp.id }))
    const lizizhaoProducts = await lizizhaoAgent.get('/api/master-data/products').expect(200)
    expect(lizizhaoProducts.body).not.toContainEqual(expect.objectContaining({ id: productId }))
    await lizizhaoAgent.put(`/api/master-data/products/${productId}`).send({
      officialName: '越权修改',
      aliasName: '越权修改',
      specification: '1箱',
      unit: '箱',
      requiresContract: true,
    }).expect(403, { message: '无权访问该产品资料' })
    await jessieAgent.delete(`/api/master-data/serviceCompanies/${subjectId}`).expect(403, { message: '无权访问该主体资料' })

    eligibleAccounts = [eligibleAccounts[1]!]
    const refreshed = await admin.get('/api/master-data-visibility/products').expect(200)
    expect(refreshed.body.users).toEqual([expect.objectContaining({ id: lizizhao.id })])
    await admin.put(`/api/master-data-visibility/products/${productId}`).send({ userIds: [jessie.id] }).expect(400)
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

  it('creates and updates whether a product requires a contract', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const admin = request.agent(app)
    await admin.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const created = await admin.post('/api/master-data/products').send({
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '5kg/箱',
      unit: '箱',
      requiresContract: false,
    }).expect(201)

    expect(created.body).toMatchObject({ officialName: '按次采购产品', requiresContract: false })

    const legacyUpdated = await admin.put(`/api/master-data/products/${created.body.id}`).send({
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '6kg/箱',
      unit: '箱',
    }).expect(200)

    expect(legacyUpdated.body).toMatchObject({ specification: '6kg/箱', requiresContract: false })

    await admin.put(`/api/master-data/products/${created.body.id}`).send({
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '5kg/箱',
      unit: '箱',
      requiresContract: 'no',
    }).expect(400, { message: '产品合同要求必须为布尔值' })

    const updated = await admin.put(`/api/master-data/products/${created.body.id}`).send({
      officialName: '按次采购产品',
      aliasName: '临采产品',
      specification: '5kg/箱',
      unit: '箱',
      requiresContract: true,
    }).expect(200)

    expect(updated.body).toMatchObject({ officialName: '按次采购产品', requiresContract: true })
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

  it('stores customer default pickup and delivery service companies', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const bootstrap = await agent.get('/api/bootstrap').expect(200)
    const nanjingHengwei = bootstrap.body.masterData.serviceCompanies.find(
      (company: { shortName: string }) => company.shortName === '南京恒伟',
    )
    const hengweiShichuang = bootstrap.body.masterData.serviceCompanies.find(
      (company: { shortName: string }) => company.shortName === '恒伟实创',
    )

    expect(nanjingHengwei).toEqual(
      expect.objectContaining({ name: '南京恒伟供应链管理有限公司' }),
    )
    expect(hengweiShichuang).toEqual(
      expect.objectContaining({ name: '恒伟实创（上海）食品科技有限公司' }),
    )

    const created = await agent
      .post('/api/master-data/customers')
      .send({
        name: '正新测试客户',
        shortName: '正新测试',
        pickupServiceCompanyId: nanjingHengwei.id,
        deliveryServiceCompanyId: hengweiShichuang.id,
      })
      .expect(201)

    expect(created.body).toEqual(
      expect.objectContaining({
        pickupServiceCompanyId: nanjingHengwei.id,
        deliveryServiceCompanyId: hengweiShichuang.id,
      }),
    )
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

  it('manages a subject stamp atomically from subject create and edit', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) })

    const created = await agent.post('/api/master-data/serviceCompanies').send({
      name: '主体用章测试有限公司',
      shortName: '主体用章测试',
      stamp: {
        name: '主体用章测试章',
        imageData: 'data:image/png;base64,c3RhbXA=',
        documentSides: ['pickup', 'delivery'],
      },
    })

    expect(created.status).toBe(201)
    let bootstrap = await agent.get('/api/bootstrap')
    expect(bootstrap.body.signingPresets).toContainEqual(expect.objectContaining({
      kind: 'stamp',
      name: '主体用章测试章',
      serviceCompanyId: created.body.id,
      documentSides: ['pickup', 'delivery'],
    }))

    await agent.post('/api/signing-presets').send({
      kind: 'stamp',
      name: '重复主体用章',
      imageData: 'data:image/png;base64,ZHVwbGljYXRl',
      serviceCompanyId: created.body.id,
      documentSides: ['pickup', 'delivery'],
    }).expect(409, { message: '该主体已绑定用章，请在主体编辑中维护' })

    await agent.put(`/api/master-data/serviceCompanies/${created.body.id}`).send({
      name: '主体用章测试有限公司',
      shortName: '主体用章测试',
      stamp: {
        name: '主体用章测试章新版',
        imageData: 'data:image/png;base64,bmV3LXN0YW1w',
        documentSides: ['delivery'],
      },
    }).expect(200)

    bootstrap = await agent.get('/api/bootstrap')
    expect(bootstrap.body.signingPresets).toContainEqual(expect.objectContaining({
      kind: 'stamp',
      name: '主体用章测试章新版',
      serviceCompanyId: created.body.id,
      documentSides: ['delivery'],
    }))

    const rejected = await agent.post('/api/master-data/serviceCompanies').send({
      name: '缺少用章图片有限公司',
      shortName: '缺章',
      stamp: { name: '缺章测试', imageData: '', documentSides: ['pickup', 'delivery'] },
    })
    expect(rejected.status).toBe(400)
    bootstrap = await agent.get('/api/bootstrap')
    expect(bootstrap.body.masterData.serviceCompanies).not.toContainEqual(
      expect.objectContaining({ name: '缺少用章图片有限公司' }),
    )

    await agent.delete(`/api/master-data/serviceCompanies/${created.body.id}`).expect(204)
    bootstrap = await agent.get('/api/bootstrap')
    expect(bootstrap.body.signingPresets).not.toContainEqual(
      expect.objectContaining({ serviceCompanyId: created.body.id }),
    )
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

  it('rejects Folio writes when the Folio client is missing instead of faking success', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'test_session' })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    await agent.post('/api/folio/customers').send({ name: 'Folio 客户' }).expect(503, {
      message: 'Folio 资料服务暂时不可用。',
    })
    await agent.post('/api/folio/sync').expect(503, {
      message: 'Folio 资料服务暂时不可用。',
    })
  })

  it('creates a Folio customer through the proxy, mirrors it, and restores a deleted record', async () => {
    const parties = [
      {
        id: 'party-new',
        name: 'Folio 新客户',
        taxId: '91310000NEW',
        customerGroupId: null,
        customerGroupName: null,
        roles: ['customer'] as const,
        contactName: '王五',
        contactPhone: '13900000000',
        status: 'active' as const,
      },
    ]
    let createCount = 0
    const folioClient = {
      async listCatalog() {
        return {
          parties: [...parties],
          ownEntities: [],
          products: [],
          categories: [],
          customerGroups: [],
        }
      },
      async createParty(_cookie: string | undefined, input: { name: string }) {
        createCount += 1
        const party = {
          id: createCount === 1 ? 'party-new' : 'party-restored',
          name: input.name,
          taxId: '91310000NEW',
          customerGroupId: null,
          customerGroupName: null,
          roles: ['customer'] as const,
          contactName: '王五',
          contactPhone: '13900000000',
          status: 'active' as const,
        }
        parties.splice(0, parties.length, party)
        return party
      },
      async createOwnEntity() {
        throw new Error('unused')
      },
      async createProduct() {
        throw new Error('unused')
      },
      async createCategory() {
        throw new Error('unused')
      },
      async createCustomerGroup() {
        throw new Error('unused')
      },
    }

    const app = await createTestApp(repository, { sessionCookieName: 'test_session', folioClient })
    const agent = request.agent(app)
    await agent.post('/api/auth/login').send({ username: adminUsername, password: initialPasswordFor(adminUsername) }).expect(200)

    const created = await agent.post('/api/folio/customers').send({
      name: 'Folio 新客户',
      taxId: '91310000NEW',
      contactName: '王五',
      contactPhone: '13900000000',
    }).expect(201)
    expect(created.body).toMatchObject({
      name: 'Folio 新客户',
      folioId: 'party-new',
      taxId: '91310000NEW',
      contactName: '王五',
    })

    parties.splice(0, parties.length)
    await agent.post('/api/folio/sync').expect(200)
    const notices = await agent.get('/api/folio/notices').expect(200)
    expect(notices.body.notices).toEqual([
      expect.objectContaining({
        eventType: 'deleted',
        title: '资料已删除',
        subjectLabel: expect.stringContaining('Folio 新客户'),
      }),
    ])

    const noticeId = notices.body.notices[0].id as string
    await agent.post(`/api/folio/notices/${noticeId}/restore`).expect(200)
    const restored = repository.listMasterData().customers.find((row) => row.name === 'Folio 新客户')
    expect(restored?.folioDeleted).toBe(false)
    expect(restored?.folioId).toBe('party-restored')
    expect((await agent.get('/api/folio/notices').expect(200)).body.notices).toEqual([])
  })

  it('grants the creating operator access to a new Folio customer after mirroring', async () => {
    const parties = [
      {
        id: 'party-operator',
        name: 'Folio 操作员客户',
        taxId: null,
        customerGroupId: null,
        customerGroupName: null,
        roles: ['customer'] as const,
        contactName: null,
        contactPhone: null,
        status: 'active' as const,
      },
    ]
    const folioClient = {
      async listCatalog() {
        return {
          parties: [...parties],
          ownEntities: [],
          products: [],
          categories: [],
          customerGroups: [],
        }
      },
      async createParty(_cookie: string | undefined, input: { name: string }) {
        const party = { ...parties[0], name: input.name }
        parties.splice(0, parties.length, party)
        return party
      },
      async createOwnEntity() {
        throw new Error('unused')
      },
      async createProduct() {
        throw new Error('unused')
      },
      async createCategory() {
        throw new Error('unused')
      },
      async createCustomerGroup() {
        throw new Error('unused')
      },
    }

    const app = await createTestApp(repository, { sessionCookieName: 'test_session', folioClient })
    repository.createUser({
      username: 'folio-operator',
      name: 'Folio 操作员',
      role: 'user',
      customerIds: [],
    })
    const operator = request.agent(app)
    await operator
      .post('/api/auth/login')
      .send({ username: 'folio-operator', password: initialPasswordFor('folio-operator') })
      .expect(200)

    const created = await operator.post('/api/folio/customers').send({
      name: 'Folio 操作员客户',
    }).expect(201)
    expect(created.body).toMatchObject({
      name: 'Folio 操作员客户',
      folioId: 'party-operator',
    })

    const afterCreate = await operator.get('/api/bootstrap').expect(200)
    expect(afterCreate.body.currentUser.customerIds).toEqual([created.body.id])
    expect(afterCreate.body.masterData.customers).toEqual([
      expect.objectContaining({ id: created.body.id, name: 'Folio 操作员客户', folioId: 'party-operator' }),
    ])
  })
})
