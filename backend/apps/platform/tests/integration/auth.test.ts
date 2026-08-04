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
import { encryptMfaSecret, generateTotpSecret, totpCode } from '../../server/auth/mfa'

let tempDir = ''
let repository: PlatformRepository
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

beforeEach(async () => {
  await createTestRepository()
})

afterEach(async () => {
  vi.useRealTimers()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth platform auth API', () => {
  it('login succeeds for active account and sets an HTTP-only cookie', async () => {
    const account = await createAccount('alice', 'correct-password')
    repository.setModuleGrant(account.id, 'stoka', true)
    const app = createApp(repository, {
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
      ],
    })
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(cookieHeader(response)).toMatch(/passauth_test=.*HttpOnly/)
    expect(cookieHeader(response)).toMatch(/Max-Age=3600/)
  })

  it('requires platform admins to enroll and verify TOTP before production administration', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-01T00:00:00.000Z'))
    await createAccount('mfa-admin', 'AdminPassword123', { isPlatformAdmin: true })
    const app = createApp(repository, {
      mfaMasterSecret: strongPlatformSessionSecret,
      requireAdminMfa: true,
      sessionCookieName: 'passauth_test',
    })
    const enrollmentAgent = request.agent(app)

    const initialLogin = await enrollmentAgent
      .post('/api/auth/login')
      .send({ username: 'mfa-admin', password: 'AdminPassword123' })
      .expect(200)
    expect(initialLogin.body.account).toMatchObject({ mfaEnabled: false, mfaRequired: true })
    await enrollmentAgent.get('/api/passauth/accounts').expect(403)

    const enrollment = await enrollmentAgent
      .post('/api/auth/mfa/enrollment/start')
      .send({ currentPassword: 'AdminPassword123' })
      .expect(200)
    expect(enrollment.body.secret).toMatch(/^[A-Z2-7]+$/)
    expect(enrollment.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//)

    const completed = await enrollmentAgent
      .post('/api/auth/mfa/enrollment/complete')
      .send({ code: totpCode(enrollment.body.secret) })
      .expect(200)
    expect(completed.body.recoveryCodes).toHaveLength(8)
    await enrollmentAgent.get('/api/auth/me').expect(200, { account: null })

    vi.setSystemTime(new Date('2026-05-01T00:01:00.000Z'))
    const challenge = await request(app)
      .post('/api/auth/login')
      .send({ username: 'mfa-admin', password: 'AdminPassword123' })
      .expect(202)
    expect(challenge.body).toMatchObject({ mfaRequired: true })
    expect(challenge.body.challengeToken).toEqual(expect.any(String))

    const authenticated = await request(app)
      .post('/api/auth/mfa/verify')
      .send({
        challengeToken: challenge.body.challengeToken,
        code: totpCode(enrollment.body.secret),
      })
      .expect(200)
    expect(authenticated.body.account).toMatchObject({ username: 'mfa-admin', mfaEnabled: true })
    expect(cookieHeader(authenticated)).toMatch(/passauth_test=.*HttpOnly/)

    const recoveryChallenge = await request(app)
      .post('/api/auth/login')
      .send({ username: 'mfa-admin', password: 'AdminPassword123' })
      .expect(202)
    await request(app)
      .post('/api/auth/mfa/verify')
      .send({ challengeToken: recoveryChallenge.body.challengeToken, code: completed.body.recoveryCodes[0] })
      .expect(200)

    const replayChallenge = await request(app)
      .post('/api/auth/login')
      .send({ username: 'mfa-admin', password: 'AdminPassword123' })
      .expect(202)
    await request(app)
      .post('/api/auth/mfa/verify')
      .send({ challengeToken: replayChallenge.body.challengeToken, code: completed.body.recoveryCodes[0] })
      .expect(401)
  })

  it('applies the persistent account throttle to MFA failures and blocked verification', async () => {
    const account = await createAccount('limited-admin', 'AdminPassword123', { isPlatformAdmin: true })
    const secret = generateTotpSecret()
    const encryptedSecret = encryptMfaSecret(secret, strongPlatformSessionSecret)
    repository.beginMfaEnrollment(account.id, encryptedSecret)
    repository.completeMfaEnrollmentWithAudit(account.id, {
      expectedSecretCiphertext: encryptedSecret,
      recoveryCodeHashes: [],
      totpCounter: -1,
    }, {
      actorAccountId: account.id,
      targetAccountId: account.id,
      action: 'enable_platform_admin_mfa',
      detail: {},
    })
    let blocked = false
    const accountLimiter = {
      check: vi.fn(() => blocked
        ? { allowed: false as const, retryAfterSeconds: 120 }
        : { allowed: true as const }),
      recordFailure: vi.fn(),
      reset: vi.fn(),
    }
    const app = createApp(repository, {
      loginAccountRateLimiter: accountLimiter,
      mfaMasterSecret: strongPlatformSessionSecret,
      requireAdminMfa: true,
    })
    const challenge = await request(app)
      .post('/api/auth/login')
      .send({ username: 'limited-admin', password: 'AdminPassword123' })
      .expect(202)

    await request(app)
      .post('/api/auth/mfa/verify')
      .send({ challengeToken: challenge.body.challengeToken, code: 'invalid-code' })
      .expect(401)
    expect(accountLimiter.recordFailure).toHaveBeenCalledWith('limited-admin')

    blocked = true
    const blockedResponse = await request(app)
      .post('/api/auth/mfa/verify')
      .send({ challengeToken: challenge.body.challengeToken, code: totpCode(secret) })
      .expect(429)
    expect(blockedResponse.headers['retry-after']).toBe('120')
  })

  it('expires the current login after 1 hour without activity', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-01T00:00:00.000Z'))
    await createAccount('idle-user', 'correct-password')
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'idle-user', password: 'correct-password' }).expect(200)

    vi.setSystemTime(new Date('2026-05-01T01:00:01.000Z'))
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('keeps the current login alive while the user continues making requests', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-01T00:00:00.000Z'))
    await createAccount('active-user', 'correct-password')
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })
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
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'absolute-timeout-user', password: 'correct-password' }).expect(200)

    for (let elapsed = 30 * 60 * 1000; elapsed < PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS; elapsed += 30 * 60 * 1000) {
      vi.setSystemTime(new Date(startedAt.getTime() + elapsed))
      await agent.get('/api/auth/me').expect(200)
    }

    vi.setSystemTime(new Date(startedAt.getTime() + PLATFORM_SESSION_ABSOLUTE_TIMEOUT_MS + 1))
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('login fails for disabled account', async () => {
    await createAccount('disabled-user', 'correct-password', { status: 'disabled' })
    const app = createApp(repository)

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
    const app = createApp(repository)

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
    const app = createApp(repository)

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
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })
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
    const app = createApp(repository)
    const operator = request.agent(app)

    await operator.post('/api/auth/login').send({ username: 'operator', password: 'correct-password' }).expect(200)
    await operator.get('/api/passauth/login-records').expect(403)
  })

  it('recovers browser document navigation to protected PassAuth APIs through login', async () => {
    const app = createApp(repository)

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
    const app = createApp(repository)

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
    const app = createApp(repository, {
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
      ],
    })
    expect(response.body.account).not.toHaveProperty('passwordHash')
    expect(response.body.account).not.toHaveProperty('password_hash')
  })

  it('/api/auth/me treats malformed session cookies as unauthenticated', async () => {
    const app = createApp(repository)

    await request(app).get('/api/auth/me').set('Cookie', 'passauth_session=%').expect(200, { account: null })
  })

  it('logout revokes the session and clears the cookie', async () => {
    await createAccount('logout-user', 'correct-password')
    const app = createApp(repository, { sessionCookieName: 'passauth_test' })
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'logout-user', password: 'correct-password' }).expect(200)
    await agent.get('/api/auth/me').expect(200)
    const response = await agent.post('/api/auth/logout').expect(200)

    expect(cookieHeader(response)).toMatch(/passauth_test=;/)
    await agent.get('/api/auth/me').expect(200, { account: null })
  })

  it('password change requires current password and then allows login with the new password', async () => {
    await createAccount('password-user', 'old-password')
    const app = createApp(repository)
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
    const app = createApp(repository)
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'password-policy-user', password: 'old-password' }).expect(200)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'short' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'alllowercase123' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'ALLUPPERCASE123' }).expect(400)
    await agent.post('/api/auth/password').send({ currentPassword: 'old-password', newPassword: 'NoNumbersHere' }).expect(400)
  })

  it('password change rejects missing or null JSON bodies without a server error', async () => {
    await createAccount('password-body-user', 'old-password')
    const app = createApp(repository)
    const agent = request.agent(app)

    await agent.post('/api/auth/login').send({ username: 'password-body-user', password: 'old-password' }).expect(200)
    await agent.post('/api/auth/password').expect(400)
    await agent.post('/api/auth/password').set('content-type', 'application/json').send('null').expect(400)
  })

  it('password change revokes existing sessions for the account', async () => {
    await createAccount('session-user', 'old-password')
    const app = createApp(repository)
    const firstAgent = request.agent(app)
    const secondAgent = request.agent(app)

    await firstAgent.post('/api/auth/login').send({ username: 'session-user', password: 'old-password' }).expect(200)
    await secondAgent.post('/api/auth/login').send({ username: 'session-user', password: 'old-password' }).expect(200)

    await firstAgent
      .post('/api/auth/password')
      .send({ currentPassword: 'old-password', newPassword: 'NewPassword123' })
      .expect(200)

    await firstAgent.get('/api/auth/me').expect(200, { account: null })
    await secondAgent.get('/api/auth/me').expect(200, { account: null })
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
      requireAdminMfa: true,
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
        requireAdminMfa: true,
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
    expect(loadPlatformConfig({ PLATFORM_TRUST_PROXY: '1' }, tempDir).trustProxy).toBe(1)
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
    expect(() => loadPlatformConfig({ PLATFORM_TRUST_PROXY: 'true' }, tempDir)).toThrow(/PLATFORM_TRUST_PROXY/)
    expect(() => loadPlatformConfig({ PLATFORM_TRUST_PROXY: 'many' }, tempDir)).toThrow(/PLATFORM_TRUST_PROXY/)
  })

  it('platform auth tables do not include forbidden module business fields', () => {
    expect(PLATFORM_SCHEMA_SQL).not.toMatch(
      /signature|phone|customerIds|customer_ids|role|operationLog|operation_log|warehouse|product/i,
    )
    expect(PLATFORM_SCHEMA_SQL).not.toMatch(/shared_password_aliases/)
  })

  it('throttles repeated failed logins and then blocks even the correct password', async () => {
    await createAccount('brute-target', 'correct-password')
    const app = createApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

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
    const app = createApp(repository, {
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
    const firstApp = createApp(repository, { trustProxy: 1 })
    const secondApp = createApp(secondRepository, { trustProxy: 1 })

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
    const app = createApp(repository, {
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
    const app = createApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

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
    const app = createApp(repository, { sessionCookieName: 'passauth_test', secureSessionCookie: false })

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
