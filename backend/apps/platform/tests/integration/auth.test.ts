import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import bcrypt from 'bcrypt'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from '../../server/createApp'
import { LOGIN_MAX_ATTEMPTS } from '../../server/auth/loginRateLimiter'
import { loadPlatformConfig } from '../../server/env'
import { PLATFORM_SCHEMA_SQL } from '../../server/db/schema'
import {
  PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS,
  createRepository,
  type PlatformRepository,
} from '../../server/db/repository'
import { hashPassword, hashPasswordAsync, verifyPassword } from '../../server/auth/password'
import { createTestServerRegistry } from '../fixtures/testServer'

let tempDir = ''
let repository: PlatformRepository
const servers = createTestServerRegistry()
const strongPlatformSessionSecret = 'platform-session-secret-32-bytes-minimum'
const strongInternalToken = 'platform-internal-token-32-bytes-minimum'
const strongInitialAdminPassword = 'platform-initial-admin-password-32-bytes-minimum'

function cookieHeader(response: request.Response): string {
  const header = response.headers['set-cookie']

  return Array.isArray(header) ? header.join('\n') : (header ?? '')
}

async function createTestRepository() {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-auth-'))
  repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
}

async function createAccount(
  username: string,
  password: string,
  options: { status?: 'active' | 'disabled'; isPlatformAdmin?: boolean } = {},
) {
  return repository.createAccount({
    username,
    passwordHash: hashPassword(password),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
  })
}

async function createTestApp(...args: Parameters<typeof createApp>) {
  return servers.listen(createApp(...args))
}

beforeEach(async () => {
  await createTestRepository()
})

afterEach(async () => {
  vi.useRealTimers()
  await servers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth platform auth API', () => {
  it('allows anonymous session lookup but protects the release probe account endpoint', async () => {
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })

    await request(app).get('/api/auth/me').expect(200, { account: null })
    await request(app).get('/api/passauth/accounts').expect(401)
  })

  it('login succeeds for active account and sets an HTTP-only cookie', async () => {
    const account = await createAccount('alice', 'correct-password')
    repository.setModuleGrant(account.id, 'stoka', true)
    const app = await createTestApp(repository, {
      sessionCookieName: 'passauth_test',
      secureSessionCookie: false,
    })

    const response = await request(app)
      .post('/api/auth/login')
      .send({ username: 'alice', password: 'correct-password' })
      .expect(200)

    expect(response.body.account).toMatchObject({
      username: 'alice',
      status: 'active',
      isPlatformAdmin: false,
      grants: [
        { accountId: account.id, moduleKey: 'formdesk', enabled: false },
        { accountId: account.id, moduleKey: 'stoka', enabled: true },
        { accountId: account.id, moduleKey: 'seal', enabled: false },
        { accountId: account.id, moduleKey: 'expenses', enabled: false },
        { accountId: account.id, moduleKey: 'richer', enabled: false },
        { accountId: account.id, moduleKey: 'folio', enabled: false },
        { accountId: account.id, moduleKey: 'label', enabled: false },
        { accountId: account.id, moduleKey: 'pacta', enabled: false },
      ],
    })
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(cookieHeader(response)).toMatch(/passauth_test=.*HttpOnly/)
    expect(cookieHeader(response)).toMatch(/Max-Age=3600/)
  })

  it('logs platform admins in directly without exposing MFA state or routes', async () => {
    await createAccount('platform-admin', 'AdminPassword123', { isPlatformAdmin: true })
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })

    const response = await request(app)
      .post('/api/auth/login')
      .send({ username: 'platform-admin', password: 'AdminPassword123' })
      .expect(200)

    expect(response.body.account).toMatchObject({ username: 'platform-admin', isPlatformAdmin: true })
    expect(response.body.account).not.toHaveProperty('mfaEnabled')
    expect(response.body.account).not.toHaveProperty('mfaRequired')
    expect(cookieHeader(response)).toMatch(/passauth_test=.*HttpOnly/)
    await request(app).post('/api/auth/mfa/verify').send({ code: '123456' }).expect(404)
  })

  it('expires the current login after 1 hour without activity', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-01T00:00:00.000Z'))
    await createAccount('idle-user', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'idle-user', password: 'correct-password' }).expect(200)

    vi.setSystemTime(new Date('2026-05-01T01:00:01.000Z'))
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('keeps the current login alive while the user continues making requests', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-01T00:00:00.000Z'))
    await createAccount('active-user', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'active-user', password: 'correct-password' }).expect(200)

    vi.setSystemTime(new Date('2026-05-01T00:59:30.000Z'))
    await agent.get('/api/auth/me').expect(200)

    vi.setSystemTime(new Date('2026-05-01T01:58:00.000Z'))
    const activeResponse = await agent.get('/api/auth/me').expect(200)
    expect(activeResponse.body.account).toMatchObject({ username: 'active-user' })

    vi.setSystemTime(new Date('2026-05-01T02:58:01.000Z'))
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('expires an active login at the absolute session lifetime', async () => {
    vi.useFakeTimers()
    const startedAt = new Date('2026-05-01T00:00:00.000Z')
    vi.setSystemTime(startedAt)
    await createAccount('absolute-timeout-user', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'absolute-timeout-user', password: 'correct-password' }).expect(200)

    for (let elapsed = 30 * 60 * 1000; elapsed < PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS; elapsed += 30 * 60 * 1000) {
      vi.setSystemTime(new Date(startedAt.getTime() + elapsed))
      await agent.get('/api/auth/me').expect(200)
    }

    vi.setSystemTime(new Date(startedAt.getTime() + PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS + 1))
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('renews a trusted browser only after explicit activity and rejects it at the rolling deadline', async () => {
    const startedAt = Date.parse('2026-05-01T00:00:00.000Z')
    const day = 24 * 60 * 60 * 1000
    vi.setSystemTime(startedAt)
    const owner = await createAccount('trusted-user', 'correct-password')
    repository.setModuleGrant(owner.id, 'label', true)
    const app = await createTestApp(repository, { secureSessionCookie: true })
    const login = await request(app).post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (iPhone) Version/26.0 Safari/605.1')
      .send({ username: owner.username, password: 'correct-password', trustDevice: true }).expect(200)
    const cookie = cookieHeader(login).split(';')[0]!
    expect(cookieHeader(login)).toMatch(/Max-Age=2592000/)
    expect(cookieHeader(login)).toMatch(/HttpOnly; Secure; SameSite=Lax/)
    expect(login.body.account).not.toHaveProperty('token')

    vi.setSystemTime(startedAt + 29 * day)
    const poll = await request(app).get('/api/auth/me').set('Cookie', cookie).expect(200)
    expect(poll.body).toMatchObject({ trusted: true, account: { id: owner.id } })
    expect(cookieHeader(poll)).toBe('')
    await request(app).get('/internal/passauth/module-access/label').set('Cookie', cookie).expect(200)
    await request(app).get('/api/auth/session').set('Cookie', cookie).expect(200, { trusted: true })
    const devices = await request(app).get('/api/auth/trusted-devices').set('Cookie', cookie).expect(200)
    // Module access advances lastActivityAt for accurate activity display without extending the 30-day rolling expiresAt
    expect(devices.body.devices).toEqual([{
      id: expect.any(String), name: 'iPhone · Safari', current: true,
      lastActivityAt: new Date(startedAt + 29 * day).toISOString(),
      expiresAt: new Date(startedAt + 30 * day).toISOString(),
    }])
    await request(app).post('/api/auth/session').set('Cookie', cookie).set('Origin', 'https://unrelated.example').expect(403)
    const renewal = await request(app).post('/api/auth/session').set('Cookie', cookie).expect(200, { trusted: true })
    expect(cookieHeader(renewal)).toMatch(/Max-Age=2592000/)
    vi.setSystemTime(startedAt + 58 * day)
    await request(app).get('/api/auth/session').set('Cookie', cookie).expect(200, { trusted: true })
    vi.setSystemTime(startedAt + 59 * day)
    await request(app).post('/api/auth/session').set('Cookie', cookie).expect(401)
    await request(app).get('/internal/passauth/module-access/label').set('Cookie', cookie).expect(401)
  })

  it('isolates device management by account and revokes the right sessions on removal, logout and password change', async () => {
    const owner = await createAccount('device-owner', 'correct-password')
    const other = await createAccount('other-user', 'correct-password')
    const app = await createTestApp(repository)
    async function signIn(username: string, trustDevice = true) {
      const response = await request(app).post('/api/auth/login')
        .send({ username, password: 'correct-password', trustDevice }).expect(200)
      return cookieHeader(response).split(';')[0]!
    }

    const first = await signIn(owner.username)
    const second = await signIn(owner.username)
    const outsider = await signIn(other.username, false)
    const list = await request(app).get('/api/auth/trusted-devices').set('Cookie', first).expect(200)
    expect(list.body.devices).toHaveLength(2)
    const currentDevice = list.body.devices.find((device: { current: boolean }) => device.current)
    const otherDevice = list.body.devices.find((device: { current: boolean }) => !device.current)
    const removeOther = '/api/auth/trusted-devices/' + otherDevice.id
    await request(app).get('/api/auth/trusted-devices').set('Cookie', outsider).expect(200, { devices: [] })
    await request(app).delete(removeOther).set('Cookie', outsider).expect(404)
    await request(app).delete(removeOther).set('Cookie', first).expect(200, { current: false })
    await request(app).get('/api/auth/session').set('Cookie', second).expect(401)

    const removed = await request(app).delete('/api/auth/trusted-devices/' + currentDevice.id)
      .set('Cookie', first).expect(200, { current: true })
    expect(cookieHeader(removed)).toMatch(/passauth_session=;/)
    await request(app).get('/api/auth/session').set('Cookie', first).expect(401)

    const third = await signIn(owner.username)
    const fourth = await signIn(owner.username)
    await request(app).post('/api/auth/logout').set('Cookie', third).expect(200)
    await request(app).get('/api/auth/session').set('Cookie', third).expect(401)
    await request(app).get('/api/auth/session').set('Cookie', fourth).expect(200)
    const ordinary = await signIn(owner.username, false)
    const passwordChangeResponse = await request(app).post('/api/auth/password').set('Cookie', ordinary)
      .send({ currentPassword: 'correct-password', newPassword: 'NewExamplePass2026!', trustDevice: true }).expect(200)
    expect(passwordChangeResponse.body.ok).toBe(true)
    expect(passwordChangeResponse.body.trusted).toBe(true)
    expect(passwordChangeResponse.body.account).toMatchObject({ id: owner.id, mustChangePassword: false })
    const rotatedCookie = cookieHeader(passwordChangeResponse).split(';')[0]!
    expect(cookieHeader(passwordChangeResponse)).toMatch(/Max-Age=2592000/)
    // Both other-device sessions and the pre-change cookie are immediately revoked
    await request(app).get('/api/auth/session').set('Cookie', fourth).expect(401)
    await request(app).get('/api/auth/session').set('Cookie', ordinary).expect(401)
    // The newly rotated cookie is immediately authenticated as a trusted session
    await request(app).get('/api/auth/session').set('Cookie', rotatedCookie).expect(200, { trusted: true })
  })

  it('login fails for disabled account', async () => {
    await createAccount('disabled-user', 'correct-password', { status: 'disabled' })
    const app = await createTestApp(repository)

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'disabled-user', password: 'correct-password' })
      .expect(401)
  })

  it('login supports migrated Stoka bcrypt password hashes', async () => {
    repository.createAccount({
      username: 'stoka-user',
      passwordHash: bcrypt.hashSync('stoka-password', 4),
      status: 'active',
      isPlatformAdmin: false,
    })
    const app = await createTestApp(repository)

    await request(app).post('/api/auth/login').send({ username: 'stoka-user', password: 'wrong-password' }).expect(401)
    await request(app).post('/api/auth/login').send({ username: 'stoka-user', password: 'stoka-password' }).expect(200)
  })

  it('verifies supported password hashes asynchronously and rejects wrong passwords', async () => {
    const pbkdf2Hash = hashPassword('correct-password')
    const pbkdf2Verification = verifyPassword('correct-password', pbkdf2Hash)

    expect(pbkdf2Verification).toBeInstanceOf(Promise)
    await expect(pbkdf2Verification).resolves.toBe(true)
    await expect(verifyPassword('wrong-password', pbkdf2Hash)).resolves.toBe(false)

    const bcryptHash = await bcrypt.hash('bcrypt-password', 4)
    const bcryptVerification = verifyPassword('bcrypt-password', bcryptHash)

    expect(bcryptVerification).toBeInstanceOf(Promise)
    await expect(bcryptVerification).resolves.toBe(true)
    await expect(verifyPassword('wrong-password', bcryptHash)).resolves.toBe(false)

    const asyncHashResult = hashPasswordAsync('async-password')
    expect(asyncHashResult).toBeInstanceOf(Promise)
    const asyncHash = await asyncHashResult
    await expect(verifyPassword('async-password', asyncHash)).resolves.toBe(true)
    await expect(verifyPassword('wrong-password', asyncHash)).resolves.toBe(false)
  })

  it('login rejects retired module password aliases', async () => {
    await createAccount('merged-user', 'formdesk-password')
    const app = await createTestApp(repository)

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'merged-user', password: 'formdesk-password' })
      .expect(200)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'merged-user', password: 'stoka-password' })
      .expect(401)
    await request(app).post('/api/auth/login').send({ username: 'merged-user', password: 'wrong-password' }).expect(401)
  })

  it('platform admins can list successful login records for all accounts', async () => {
    await createAccount('admin', 'admin-password', { isPlatformAdmin: true })
    const operator = await createAccount('operator', 'operator-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })
    const admin = request.agent(app)

    await admin
      .post('/api/auth/login')
      .set('User-Agent', 'Admin Browser')
      .send({ username: 'admin', password: 'admin-password' })
      .expect(200)

    await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Operator Browser')
      .send({ username: 'operator', password: 'operator-password' })
      .expect(200)

    const response = await admin.get('/api/passauth/login-records').expect(200)

    expect(response.body.records).toEqual([
      expect.objectContaining({
        accountId: operator.id,
        username: 'operator',
        displayName: 'operator',
        loggedInAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        userAgent: 'Operator Browser',
      }),
      expect.objectContaining({
        username: 'admin',
        displayName: 'admin',
        loggedInAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        userAgent: 'Admin Browser',
      }),
    ])
    expect(response.body.records[0]).not.toHaveProperty('passwordHash')
  })

  it('login records require a platform admin', async () => {
    await createAccount('operator', 'correct-password')
    const app = await createTestApp(repository)
    const operator = request.agent(app)

    await operator.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    await operator.get('/api/passauth/login-records').expect(403)
  })

  it('recovers browser document navigation to protected PassAuth APIs through login', async () => {
    const app = await createTestApp(repository)

    const browserResponse = await request(app)
      .get('/api/passauth/accounts')
      .set('Accept', 'text/html,application/xhtml+xml')
      .expect(302)

    expect(browserResponse.headers.location).toBe('/trada/login?next=%2Ftrada%2Fpassauth%2F')

    await request(app)
      .get('/api/passauth/accounts')
      .set('Accept', 'application/json')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('login rejects missing or null JSON bodies without a server error', async () => {
    const app = await createTestApp(repository)

    await request(app).post('/api/auth/login').expect(401)
    await request(app).post('/api/auth/login').set('content-type', 'application/json').send('null').expect(400)
  })

  it('/api/auth/me returns minimal account data without a password hash', async () => {
    await createAccount('me-user', 'correct-password', { isPlatformAdmin: true })
    const account = repository.getAccountByUsername('me-user')

    if (!account) {
      throw new Error('test account missing')
    }

    repository.setModuleGrant(account.id, 'formdesk', true)
    const app = await createTestApp(repository, {
      sessionCookieName: 'passauth_test',
      moduleAdminClient: {
        getAccountDisplayName: async () => '模块显示名',
      } as never,
    })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'me-user', password: 'correct-password' }).expect(200)
    const response = await agent.get('/api/auth/me').expect(200)

    expect(response.body.account).toMatchObject({
      username: 'me-user',
      displayName: '模块显示名',
      status: 'active',
      isPlatformAdmin: true,
      grants: [
        { accountId: account.id, moduleKey: 'formdesk', enabled: true },
        { accountId: account.id, moduleKey: 'stoka', enabled: false },
        { accountId: account.id, moduleKey: 'seal', enabled: false },
        { accountId: account.id, moduleKey: 'expenses', enabled: false },
        { accountId: account.id, moduleKey: 'richer', enabled: false },
        { accountId: account.id, moduleKey: 'folio', enabled: false },
        { accountId: account.id, moduleKey: 'label', enabled: false },
        { accountId: account.id, moduleKey: 'pacta', enabled: false },
      ],
    })
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(response.body.account).not.toHaveProperty('password_hash')
  })

  it('/api/auth/me treats malformed session cookies as unauthenticated', async () => {
    const app = await createTestApp(repository)

    await request(app).get('/api/auth/me').set('Cookie', 'passauth_session=%').expect(200, { account: null })
  })

  it('logout revokes the session and clears the cookie', async () => {
    await createAccount('logout-user', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'logout-user', password: 'correct-password' }).expect(200)
    await agent.get('/api/auth/me').expect(200)
    const response = await agent.post('/api/auth/logout').expect(200)

    expect(cookieHeader(response)).toMatch(/passauth_test=;/)
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('password change requires current password and then allows login with the new password', async () => {
    await createAccount('password-user', 'old-password')
    const app = await createTestApp(repository)
    const agent = request.agent(app)

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'password-user', password: 'legacy-stoka-password' })
      .expect(401)
    await agent.post('/api/auth/login').send({ username: 'password-user', password: 'old-password' }).expect(200)
    await agent
      .post('/api/auth/password')
      .send({ currentPassword: 'wrong-password', newPassword: 'NewPassword123' })
      .expect(400)
    await agent
      .post('/api/auth/password')
      .send({ currentPassword: 'legacy-stoka-password', newPassword: 'NewPassword123' })
      .expect(400)

    await agent
      .post('/api/auth/password')
      .send({ currentPassword: 'old-password', newPassword: 'NewPassword123' })
      .expect(200)

    await request(app).post('/api/auth/login').send({ username: 'password-user', password: 'old-password' }).expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'password-user', password: 'legacy-stoka-password' })
      .expect(401)
    await request(app).post('/api/auth/login').send({ username: 'password-user', password: 'NewPassword123' }).expect(200)
  })

  it('password change rejects each missing password requirement', async () => {
    await createAccount('password-policy-user', 'old-password')
    const app = await createTestApp(repository)
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'password-policy-user', password: 'old-password' }).expect(200)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'short' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'alllowercase123' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'ALLUPPERCASE123' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'NoNumbersHere' }).expect(400)
  })

  it('password change rejects missing or null JSON bodies without a server error', async () => {
    await createAccount('password-body-user', 'old-password')
    const app = await createTestApp(repository)
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'password-body-user', password: 'old-password' }).expect(200)
    await agent.post('/api/auth/password').expect(400)
    await agent.post('/api/auth/password').set('content-type', 'application/json').send('null').expect(400)
  })

  it('password change revokes all existing sessions while seamlessly rotating a fresh session for the caller', async () => {
    await createAccount('session-user', 'old-password')
    const app = await createTestApp(repository)
    const firstLogin = await request(app)
      .post('/api/auth/login')
      .send({ username: 'session-user', password: 'old-password' })
      .expect(200)
    const firstOldCookie = cookieHeader(firstLogin).split(';')[0]!
    const secondAgent = request.agent(app)
    await secondAgent.post('/api/auth/login').send({ username: 'session-user', password: 'old-password' }).expect(200)

    const changeResponse = await request(app)
      .post('/api/auth/password')
      .set('Cookie', firstOldCookie)
      .send({ currentPassword: 'old-password', newPassword: 'NewPassword123' })
      .expect(200)

    expect(changeResponse.body.account).toMatchObject({ username: 'session-user', mustChangePassword: false })
    const rotatedCookie = cookieHeader(changeResponse).split(';')[0]!
    expect(rotatedCookie).toBeTruthy()
    expect(rotatedCookie).not.toBe(firstOldCookie)

    // Pre-change cookie and other devices are immediately invalidated
    await request(app).get('/api/auth/me').set('Cookie', firstOldCookie).expect(200, { account: null })
    await request(app).get('/api/auth/session').set('Cookie', firstOldCookie).expect(401)
    await secondAgent.get('/api/auth/me').expect(200, { account: null })
    // Rotated cookie works immediately without forcing a second password entry
    const meAfterChange = await request(app).get('/api/auth/me').set('Cookie', rotatedCookie).expect(200)
    expect(meAfterChange.body.account).toMatchObject({ username: 'session-user', mustChangePassword: false })
    await request(app).post('/api/auth/login').send({ username: 'session-user', password: 'NewPassword123' }).expect(200)
  })

  it('production env refuses missing or default PLATFORM_SESSION_SECRET', () => {
    expect(() => loadPlatformConfig({ NODE_ENV: 'production' }, tempDir)).toThrow(/PLATFORM_SESSION_SECRET/)
    expect(() =>
      loadPlatformConfig(
        {
          NODE_ENV: 'production',
          PLATFORM_SESSION_SECRET: 'dev-session-secret',
          PLATFORM_INITIAL_ADMIN_PASSWORD: 'set-explicitly',
        },
        tempDir,
      ),
    ).toThrow(/PLATFORM_SESSION_SECRET/)
  })

  it('production env refuses missing or default TRADA_INTERNAL_TOKEN', () => {
    expect(() =>
      loadPlatformConfig(
        {
          NODE_ENV: 'production',
          PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
        },
        tempDir,
      ),
    ).toThrow(/TRADA_INTERNAL_TOKEN/)

    expect(() =>
      loadPlatformConfig(
        {
          NODE_ENV: 'production',
          PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
          TRADA_INTERNAL_TOKEN: 'dev-internal-token',
        },
        tempDir,
      ),
    ).toThrow(/TRADA_INTERNAL_TOKEN/)
  })

  it('production env disables initial-admin bootstrap when only the username remains configured', () => {
    const productionEnv = {
      NODE_ENV: 'production',
      PLATFORM_INITIAL_ADMIN_USERNAME: 'admin',
      PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }

    expect(loadPlatformConfig(productionEnv, tempDir)).toMatchObject({
      initialAdminUsername: 'admin',
      initialAdminPassword: null,
    })
    expect(loadPlatformConfig({
      ...productionEnv,
      PLATFORM_INITIAL_ADMIN_PASSWORD: '   ',
    }, tempDir)).toMatchObject({
      initialAdminUsername: 'admin',
      initialAdminPassword: null,
    })
  })

  it('production env rejects an explicitly blank initial-admin username when the password is configured', () => {
    expect(() => loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_INITIAL_ADMIN_PASSWORD: strongInitialAdminPassword,
      PLATFORM_INITIAL_ADMIN_USERNAME: '   ',
      PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, tempDir)).toThrow(/PLATFORM_INITIAL_ADMIN_USERNAME/)
  })

  it('production env rejects short and placeholder secrets using UTF-8 byte length', () => {
    expect(() => loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_SESSION_SECRET: 'x',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, tempDir)).toThrow(/32/)

    expect(() => loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_SESSION_SECRET: 'change-me',
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, tempDir)).toThrow(/placeholder/i)

    expect(() => loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
      TRADA_INTERNAL_TOKEN: 'short-token',
    }, tempDir)).toThrow(/32/)

    expect(() => loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_INITIAL_ADMIN_PASSWORD: 'change-me',
      PLATFORM_INITIAL_ADMIN_USERNAME: 'admin',
      PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, tempDir)).toThrow(/placeholder/i)

    expect(loadPlatformConfig({
      NODE_ENV: 'production',
      PLATFORM_SESSION_SECRET: '密'.repeat(11),
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }, tempDir).sessionSecret).toBe('密'.repeat(11))
  })

  it('production env refuses insecure cookie or disabled trust proxy overrides', () => {
    const productionEnv = {
      NODE_ENV: 'production',
      PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
      TRADA_INTERNAL_TOKEN: strongInternalToken,
    }

    expect(() =>
      loadPlatformConfig(
        {
          ...productionEnv,
          PLATFORM_SESSION_COOKIE_SECURE: 'false',
        },
        tempDir,
      ),
    ).toThrow(/PLATFORM_SESSION_COOKIE_SECURE/)
    expect(() =>
      loadPlatformConfig(
        {
          ...productionEnv,
          PLATFORM_TRUST_PROXY: 'false',
        },
        tempDir,
      ),
    ).toThrow(/PLATFORM_TRUST_PROXY/)
    expect(() =>
      loadPlatformConfig(
        {
          ...productionEnv,
          PLATFORM_TRUST_PROXY: '0',
        },
        tempDir,
      ),
    ).toThrow(/PLATFORM_TRUST_PROXY/)
  })

  it.each(['staging', 'qa'])(
    'applies production secret, cookie, and proxy guards in %s',
    (nodeEnv) => {
      expect(() => loadPlatformConfig({ NODE_ENV: nodeEnv }, tempDir)).toThrow(/PLATFORM_SESSION_SECRET/)

      const hardenedEnv = {
        NODE_ENV: nodeEnv,
        PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
        TRADA_INTERNAL_TOKEN: strongInternalToken,
      }
      expect(loadPlatformConfig(hardenedEnv, tempDir)).toMatchObject({
        secureSessionCookie: true,
        trustProxy: 1,
      })
      expect(() => loadPlatformConfig({
        ...hardenedEnv,
        PLATFORM_SESSION_COOKIE_SECURE: 'false',
      }, tempDir)).toThrow(/PLATFORM_SESSION_COOKIE_SECURE/)
      expect(() => loadPlatformConfig({
        ...hardenedEnv,
        PLATFORM_TRUST_PROXY: 'false',
      }, tempDir)).toThrow(/PLATFORM_TRUST_PROXY/)
    },
  )

  it('parses trusted proxy hop counts without trusting every forwarded address', () => {
    expect(loadPlatformConfig({ NODE_ENV: 'development', PLATFORM_TRUST_PROXY: '1' }, tempDir).trustProxy).toBe(1)
    expect(
      loadPlatformConfig(
        {
          NODE_ENV: 'production',
          PLATFORM_SESSION_SECRET: strongPlatformSessionSecret,
          TRADA_INTERNAL_TOKEN: strongInternalToken,
        },
        tempDir,
      ).trustProxy,
    ).toBe(1)
    expect(() => loadPlatformConfig({ NODE_ENV: 'development', PLATFORM_TRUST_PROXY: 'true' }, tempDir)).toThrow(/PLATFORM_TRUST_PROXY/)
    expect(() => loadPlatformConfig({ NODE_ENV: 'development', PLATFORM_TRUST_PROXY: 'many' }, tempDir)).toThrow(/PLATFORM_TRUST_PROXY/)
  })

  it('platform auth tables do not include forbidden module business fields', () => {
    expect(PLATFORM_SCHEMA_SQL).not.toMatch(
      /signature|phone|customerIds|customer_ids|role|operationLog|operation_log|warehouse|product/i,
    )
    expect(PLATFORM_SCHEMA_SQL).not.toMatch(/shared_password_aliases/)
  })

  it('throttles repeated failed logins and then blocks even the correct password', async () => {
    await createAccount('brute-target', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

    for (let attempt = 0; attempt < LOGIN_MAX_ATTEMPTS; attempt += 1) {
      await request(app)
        .post('/api/auth/login')
        .send({ username: 'brute-target', password: 'wrong-password' })
        .expect(401)
    }

    const locked = await request(app)
      .post('/api/auth/login')
      .send({ username: 'brute-target', password: 'wrong-password' })
      .expect(429)
    expect(locked.headers['retry-after']).toBeDefined()

    // The lock holds even when the right password is supplied during cooldown.
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'brute-target', password: 'correct-password' })
      .expect(429)
  })

  it('throttles username spraying across one trusted client IP', async () => {
    const app = await createTestApp(repository, {
      sessionCookieName: 'passauth_test',
      secureSessionCookie: false,
      trustProxy: 1,
    })

    for (let attempt = 0; attempt < LOGIN_MAX_ATTEMPTS; attempt += 1) {
      await request(app)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '203.0.113.10')
        .send({ username: `spray-${attempt}`, password: 'wrong-password' })
        .expect(401)
    }

    const locked = await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.10')
      .send({ username: 'another-spray-target', password: 'wrong-password' })
      .expect(429)
    expect(locked.headers['retry-after']).toBeDefined()

    await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '203.0.113.11')
      .send({ username: 'different-ip-target', password: 'wrong-password' })
      .expect(401)
  })

  it('shares an account throttle across processes and changing client IPs', async () => {
    await createAccount('distributed-target', 'correct-password')
    const secondRepository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
    const firstApp = await createTestApp(repository, { trustProxy: 1 })
    const secondApp = await createTestApp(secondRepository, { trustProxy: 1 })

    try {
      for (let attempt = 0; attempt < LOGIN_MAX_ATTEMPTS; attempt += 1) {
        const app = attempt % 2 === 0 ? firstApp : secondApp
        await request(app)
          .post('/api/auth/login')
          .set('X-Forwarded-For', `203.0.113.${attempt + 1}`)
          .send({ username: 'distributed-target', password: 'wrong-password' })
          .expect(401)
      }

      const locked = await request(secondApp)
        .post('/api/auth/login')
        .set('X-Forwarded-For', '198.51.100.25')
        .send({ username: 'distributed-target', password: 'correct-password' })
        .expect(429)
      expect(locked.headers['retry-after']).toBeDefined()
    } finally {
      secondRepository.close()
    }
  })

  it('uses the one-hop client IP for login throttling when X-Forwarded-For contains spoofed entries', async () => {
    const ipThrottleEvents: string[] = []
    const app = await createTestApp(repository, {
      sessionCookieName: 'passauth_test',
      secureSessionCookie: false,
      trustProxy: 1,
      loginIpRateLimiter: {
        check(key) {
          ipThrottleEvents.push(`check:${key}`)
          return { allowed: true as const }
        },
        recordFailure(key) {
          ipThrottleEvents.push(`failure:${key}`)
        },
        reset() {
          throw new Error('unexpected successful login')
        },
      },
    })

    await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.77, 203.0.113.10')
      .send({ username: 'spoof-one', password: 'wrong-password' })
      .expect(401)
    await request(app)
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.88, 203.0.113.10')
      .send({ username: 'spoof-two', password: 'wrong-password' })
      .expect(401)

    expect(ipThrottleEvents).toEqual([
      'check:203.0.113.10',
      'failure:203.0.113.10',
      'check:203.0.113.10',
      'failure:203.0.113.10',
    ])
  })

  it('records a login_failed audit entry for a known account and skips unknown usernames', async () => {
    const account = await createAccount('audit-target', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'audit-target', password: 'wrong-password' })
      .expect(401)
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'ghost-user', password: 'whatever' })
      .expect(401)

    const failedLogs = repository.listAuditLogs().filter((log) => log.action === 'login_failed')
    expect(failedLogs).toHaveLength(1)
    expect(failedLogs[0]).toMatchObject({ actorAccountId: account.id, targetAccountId: account.id })
    expect(failedLogs[0].detail).not.toHaveProperty('password')
  })

  it('clears the throttle counter after a successful login', async () => {
    await createAccount('reset-user', 'correct-password')
    const app = await createTestApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

    for (let attempt = 0; attempt < LOGIN_MAX_ATTEMPTS - 1; attempt += 1) {
      await request(app)
        .post('/api/auth/login')
        .send({ username: 'reset-user', password: 'wrong-password' })
        .expect(401)
    }

    await request(app)
      .post('/api/auth/login')
      .send({ username: 'reset-user', password: 'correct-password' })
      .expect(200)

    // Counter reset means a fresh batch of attempts is allowed (not immediately locked).
    await request(app)
      .post('/api/auth/login')
      .send({ username: 'reset-user', password: 'wrong-password' })
      .expect(401)
  })
})
