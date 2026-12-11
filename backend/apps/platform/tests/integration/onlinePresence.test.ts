import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { READ_ONLY_PREVIEW_COOKIE } from '@trada/shared/moduleAccess'

import { hashPassword } from '../../server/auth/password'
import { createApp } from '../../server/createApp'
import { createRepository, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'

let tempDir = ''
let repository: PlatformRepository
const servers = createTestServerRegistry()

function extractCookie(response: request.Response, cookieName: string): string {
  const header = response.headers['set-cookie']
  const list = Array.isArray(header) ? header : header ? [header] : []
  const matched = list.find((entry) => entry.startsWith(`${cookieName}=`))
  return matched ? matched.split(';', 1)[0] ?? '' : ''
}

async function login(
  app: ReturnType<typeof servers.listen> extends Promise<infer T> ? T : never,
  username: string,
  password: string,
  cookieName = 'passauth_test',
) {
  const response = await request(app)
    .post('/api/auth/login')
    .send({ username, password })
    .expect(200)
  return extractCookie(response, cookieName)
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'platform-presence-'))
  repository = createRepository({ sqlitePath: join(tempDir, 'platform.sqlite') })
})

afterEach(async () => {
  vi.useRealTimers()
  await servers.closeAll()
  repository.close()
  await rm(tempDir, { recursive: true, force: true })
})

describe('PassAuth online presence API', () => {
  it('rejects unauthenticated requests without exposing any account data', async () => {
    const app = await servers.listen(createApp(repository, { sessionCookieName: 'passauth_test' }))

    const getRes = await request(app).get('/api/auth/presence').expect(401)
    expect(getRes.body).not.toHaveProperty('users')
    expect(getRes.body).not.toHaveProperty('onlineCount')

    const hbRes = await request(app).post('/api/auth/presence/heartbeat').send({ clientId: 'tab-1' }).expect(401)
    expect(hbRes.body).not.toHaveProperty('users')

    await request(app).post('/api/auth/presence/leave').send({ clientId: 'tab-1' }).expect(401)
  })

  it('tracks active users for all logged-in employees with only count and display name, deduplicating tabs and expiring idle users', async () => {
    let now = 1_700_000_000_000
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))

    const alice = repository.createAccount({
      username: 'alice',
      displayName: '张三',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })
    const bob = repository.createAccount({
      username: 'bob',
      displayName: '李四',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })

    const aliceCookie = await login(app, 'alice', 'StrongPass123!')
    const bobCookie = await login(app, 'bob', 'StrongPass123!')

    // Alice opens two tabs; extra fields like appKey/module must be ignored and never returned.
    const hb1 = await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', aliceCookie)
      .send({ clientId: 'alice-tab-1', appKey: 'stoka', module: 'stoka', path: '/trada/stoka/' })
      .expect(200)
    expect(hb1.headers['set-cookie']).toBeUndefined()
    expect(hb1.body.onlineCount).toBe(1)
    expect(hb1.body.users).toEqual([{ id: alice.id, name: '张三' }])
    expect(Object.keys(hb1.body.users[0])).toEqual(['id', 'name'])
    // Bob already has a login session and is not online yet, so Bob appears in recentOfflineUsers with only id/name/lastOnlineAt
    expect(hb1.body.recentOfflineUsers).toHaveLength(1)
    expect(hb1.body.recentOfflineUsers[0]).toMatchObject({ id: bob.id, name: '李四' })
    expect(typeof hb1.body.recentOfflineUsers[0].lastOnlineAt).toBe('string')
    expect(Object.keys(hb1.body.recentOfflineUsers[0]).sort()).toEqual(['id', 'lastOnlineAt', 'name'])

    await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', aliceCookie)
      .send({ clientId: 'alice-tab-2' })
      .expect(200)

    const hbBob = await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', bobCookie)
      .send({ clientId: 'bob-tab-1' })
      .expect(200)
    expect(hbBob.body.onlineCount).toBe(2)
    expect(hbBob.body.users.map((u: { name: string }) => u.name).sort()).toEqual(['张三', '李四'])
    expect(hbBob.body.recentOfflineUsers).toEqual([])

    // Regular employee Alice can read online users (all-staff visible)
    const getAlice = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', aliceCookie)
      .expect(200)
    expect(getAlice.headers['set-cookie']).toBeUndefined()
    expect(getAlice.body.onlineCount).toBe(2)

    // Closing one of Alice's two tabs keeps Alice online
    await request(app)
      .post('/api/auth/presence/leave')
      .set('Cookie', aliceCookie)
      .send({ clientId: 'alice-tab-1' })
      .expect(200)
    const afterOneTabClosed = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', bobCookie)
      .expect(200)
    expect(afterOneTabClosed.body.onlineCount).toBe(2)

    // Closing Alice's remaining tab keeps Alice online inside the 8s navigation grace window,
    // and marks Alice offline once the grace window elapses
    now += 15_000
    const leaveAt = now
    await request(app)
      .post('/api/auth/presence/leave')
      .set('Cookie', aliceCookie)
      .send({ clientId: 'alice-tab-2' })
      .expect(200)

    now += 4_000
    const insideGraceWindow = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', bobCookie)
      .expect(200)
    expect(insideGraceWindow.body.onlineCount).toBe(2)

    now += 5_000
    const afterAllAliceTabsClosed = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', bobCookie)
      .expect(200)
    expect(afterAllAliceTabsClosed.body).toEqual({
      onlineCount: 1,
      users: [{ id: bob.id, name: '李四' }],
      recentOfflineUsers: [{ id: alice.id, name: '张三', lastOnlineAt: new Date(leaveAt).toISOString() }],
    })

    // Advancing clock beyond TTL expires Bob automatically; both Bob and Alice appear in recentOfflineUsers ordered most-recent first
    now += 95_000
    const afterExpiry = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', bobCookie)
      .expect(200)
    expect(afterExpiry.body.onlineCount).toBe(0)
    expect(afterExpiry.body.users).toEqual([])
    expect(afterExpiry.body.recentOfflineUsers.map((u: { id: string }) => u.id)).toEqual([alice.id, bob.id])
  })

  it('returns at most 3 recent offline active users sorted by lastOnlineAt desc without duplicating online users', async () => {
    let now = 1_700_000_000_000
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))

    const accounts = [
      { username: 'u1', displayName: '员工一' },
      { username: 'u2', displayName: '员工二' },
      { username: 'u3', displayName: '员工三' },
      { username: 'u4', displayName: '员工四' },
      { username: 'u5', displayName: '员工五' },
    ].map((spec) => repository.createAccount({
      username: spec.username,
      displayName: spec.displayName,
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    }))

    const cookies: string[] = []
    for (const acc of accounts) {
      cookies.push(await login(app, acc.username, 'StrongPass123!'))
    }

    // u1..u4 go online then leave at distinct timestamps; u5 stays online
    for (let i = 0; i < 4; i += 1) {
      now += 60_000
      await request(app)
        .post('/api/auth/presence/heartbeat')
        .set('Cookie', cookies[i]!)
        .send({ clientId: `tab-${i}` })
        .expect(200)
      now += 10_000
      await request(app)
        .post('/api/auth/presence/leave')
        .set('Cookie', cookies[i]!)
        .send({ clientId: `tab-${i}` })
        .expect(200)
    }

    now += 30_000
    const res = await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', cookies[4]!)
      .send({ clientId: 'tab-4' })
      .expect(200)

    expect(res.body.onlineCount).toBe(1)
    expect(res.body.users).toEqual([{ id: accounts[4]!.id, name: '员工五' }])
    expect(res.body.recentOfflineUsers).toHaveLength(3)
    expect(res.body.recentOfflineUsers.map((u: { name: string }) => u.name)).toEqual(['员工四', '员工三', '员工二'])

    // Disabling u4 immediately removes u4 from recentOfflineUsers and surfaces u1
    repository.setAccountStatus(accounts[3]!.id, 'disabled')
    const afterDisable = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', cookies[4]!)
      .expect(200)
    expect(afterDisable.body.recentOfflineUsers.map((u: { name: string }) => u.name)).toEqual(['员工三', '员工二', '员工一'])
  })

  it('removes user immediately on logout and supports readonlyPreview as the real admin session', async () => {
    const app = await servers.listen(createApp(repository, { sessionCookieName: 'passauth_test' }))

    const admin = repository.createAccount({
      username: 'admin',
      displayName: '管理员甲',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const target = repository.createAccount({
      username: 'staff',
      displayName: '同事乙',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })

    const adminCookie = await login(app, 'admin', 'StrongPass123!')
    const staffCookie = await login(app, 'staff', 'StrongPass123!')

    // Start readonlyPreview as admin viewing target
    const previewRes = await request(app)
      .post('/api/passauth/readonly-preview')
      .set('Cookie', adminCookie)
      .send({ targetAccountId: target.id })
      .expect(200)
    const previewCookie = extractCookie(previewRes, READ_ONLY_PREVIEW_COOKIE)
    expect(previewCookie).toBeTruthy()

    // Presence heartbeat during readonlyPreview must succeed and record the real admin, NOT the preview target
    const previewHb = await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', `${adminCookie}; ${previewCookie}`)
      .send({ clientId: 'admin-preview-tab' })
      .expect(200)
    expect(previewHb.body.onlineCount).toBe(1)
    expect(previewHb.body.users).toEqual([{ id: admin.id, name: '管理员甲' }])
    expect(previewHb.body.recentOfflineUsers).toHaveLength(1)
    expect(previewHb.body.recentOfflineUsers[0]).toMatchObject({ id: target.id, name: '同事乙' })

    // Staff logs in and heartbeats too
    await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', staffCookie)
      .send({ clientId: 'staff-tab' })
      .expect(200)

    // Staff logs out -> immediately offline and recorded in recentOfflineUsers
    await request(app)
      .post('/api/auth/logout')
      .set('Cookie', staffCookie)
      .expect(200)

    const afterStaffLogout = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', `${adminCookie}; ${previewCookie}`)
      .expect(200)
    expect(afterStaffLogout.body.onlineCount).toBe(1)
    expect(afterStaffLogout.body.users).toEqual([{ id: admin.id, name: '管理员甲' }])
    expect(afterStaffLogout.body.recentOfflineUsers).toHaveLength(1)
    expect(afterStaffLogout.body.recentOfflineUsers[0]).toMatchObject({ id: target.id, name: '同事乙' })
  })

  it('allows mustChangePassword sessions to heartbeat while blocking non-whitelisted APIs, and rotates session seamlessly on password change', async () => {
    const app = await servers.listen(createApp(repository, { sessionCookieName: 'passauth_test' }))
    const admin = repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const newcomer = repository.createAccount({
      username: 'newcomer',
      displayName: '新员工',
      passwordHash: hashPassword('TempPass123456!'),
      status: 'active',
      isPlatformAdmin: false,
      mustChangePassword: true,
    })

    const adminCookie = await login(app, admin.username, 'StrongPass123!')
    const tempCookie = await login(app, newcomer.username, 'TempPass123456!')

    // Non-whitelisted APIs remain strictly blocked with 401
    await request(app).get('/api/auth/trusted-devices').set('Cookie', tempCookie).expect(401)
    await request(app).get('/api/passauth/accounts').set('Cookie', tempCookie).expect(401)

    // Presence heartbeat is allowed and immediately marks newcomer online in admin directory
    const hb = await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', tempCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ clientId: 'pw-change-tab' })
      .expect(200)
    expect(hb.body.users).toEqual([{ id: newcomer.id, name: '新员工' }])

    const dirBefore = await request(app).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    const newcomerBefore = dirBefore.body.accounts.find((a: { id: string }) => a.id === newcomer.id)
    expect(newcomerBefore.isOnline).toBe(true)
    expect(newcomerBefore.mustChangePassword).toBe(true)

    // Password change revokes old cookie and issues a fresh 30-day trusted cookie
    const pwRes = await request(app)
      .post('/api/auth/password')
      .set('Cookie', tempCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ currentPassword: 'TempPass123456!', newPassword: 'FormalPassword2026!', trustDevice: true })
      .expect(200)
    expect(pwRes.body.account).toMatchObject({ id: newcomer.id, mustChangePassword: false })
    expect(pwRes.body.trusted).toBe(true)
    const freshCookie = extractCookie(pwRes, 'passauth_test')
    expect(freshCookie).toBeTruthy()
    expect(freshCookie).not.toBe(tempCookie)

    // Old temp cookie is immediately 401; fresh cookie is immediately usable
    await request(app).get('/api/auth/session').set('Cookie', tempCookie).expect(401)
    await request(app).get('/api/auth/session').set('Cookie', freshCookie).expect(200, { trusted: true })
    const devices = await request(app).get('/api/auth/trusted-devices').set('Cookie', freshCookie).expect(200)
    expect(devices.body.devices).toHaveLength(1)
    expect(devices.body.devices[0].name).toBe('Mac · Chrome')
  })

  it('evicts online state immediately on disable, password reset, temp password, and trusted device removal, and warms up on restart', async () => {
    let now = Date.parse('2026-12-11T02:00:00.000Z')
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))
    const admin = repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const u1 = repository.createAccount({
      username: 'u1',
      displayName: '员工甲',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })
    const u2 = repository.createAccount({
      username: 'u2',
      displayName: '员工乙',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })

    const adminCookie = await login(app, admin.username, 'StrongPass123!')
    const u1DeviceA = extractCookie(
      await request(app).post('/api/auth/login')
        .set('User-Agent', 'Mozilla/5.0 (Macintosh) Chrome/126.0.0.0')
        .send({ username: 'u1', password: 'StrongPass123!', trustDevice: true }).expect(200),
      'passauth_test',
    )
    const u1DeviceB = extractCookie(
      await request(app).post('/api/auth/login')
        .set('User-Agent', 'Mozilla/5.0 (iPhone) Safari/605.1')
        .send({ username: 'u1', password: 'StrongPass123!', trustDevice: true }).expect(200),
      'passauth_test',
    )
    const u2Cookie = await login(app, 'u2', 'StrongPass123!')

    // u1 device B heartbeats (only device B is online); device A revokes device B -> u1 immediately offline
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', u1DeviceB).send({ clientId: 'b1' }).expect(200)
    const devList = await request(app).get('/api/auth/trusted-devices').set('Cookie', u1DeviceA).expect(200)
    const otherDevice = devList.body.devices.find((d: { current: boolean }) => !d.current)
    await request(app).delete(`/api/auth/trusted-devices/${otherDevice.id}`).set('Cookie', u1DeviceA).expect(200, { current: false })
    const afterRemoveDevice = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(afterRemoveDevice.body.users.map((u: { id: string }) => u.id)).not.toContain(u1.id)

    // u2 heartbeats -> admin generates temp password -> 0ms offline, write API returns isOnline: false
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', u2Cookie).send({ clientId: 'u2-tab' }).expect(200)
    const tempPwRes = await request(app)
      .post(`/api/passauth/accounts/${u2.id}/temporary-password`)
      .set('Cookie', adminCookie)
      .expect(200)
    expect(tempPwRes.body.account).toMatchObject({ id: u2.id, isOnline: false, feishuBound: false, roleTemplateName: null })
    expect(tempPwRes.body.account.templateGrantOverrides).toEqual({ extraModules: [], missingModules: [] })

    // u1 device A heartbeats -> admin resets password -> 0ms offline
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', u1DeviceA).send({ clientId: 'a1' }).expect(200)
    const resetRes = await request(app)
      .post(`/api/passauth/accounts/${u1.id}/password-reset`)
      .set('Cookie', adminCookie)
      .send({ newPassword: 'ResetPass2026!', confirmation: 'u1', mustChangePassword: true })
      .expect(200)
    expect(resetRes.body.account.isOnline).toBe(false)

    // u1 logs in with reset password, heartbeats, then admin disables -> 0ms offline
    const u1AfterReset = await login(app, 'u1', 'ResetPass2026!')
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', u1AfterReset).send({ clientId: 'a2' }).expect(200)
    const disableRes = await request(app)
      .patch(`/api/passauth/accounts/${u1.id}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'disabled', confirmation: 'u1' })
      .expect(200)
    expect(disableRes.body.account.isOnline).toBe(false)

    // Admin heartbeats -> simulate service restart 20s later -> admin is warmed up as online, disabled u1 is not
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', adminCookie).send({ clientId: 'admin-tab' }).expect(200)
    now += 20_000
    const restartedApp = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))
    const warmedPresence = await request(restartedApp).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(warmedPresence.body.users).toEqual([{ id: admin.id, name: '管理员' }])
  })

  it('keeps online presence & device synced via internal auth without internal UA pollution, isolates readonlyPreview, and logs 1 daily trusted_session_resume per Asia/Shanghai day', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // 2026-12-10 10:00 Asia/Shanghai
    let now = Date.parse('2026-12-10T02:00:00.000Z')
    vi.setSystemTime(now)
    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      internalToken: 'test-internal-token',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))

    repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const staff = repository.createAccount({
      username: 'staff',
      displayName: '业务员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })
    repository.setModuleGrant(staff.id, 'pacta', true)

    const adminCookie = await login(app, 'admin', 'StrongPass123!')

    // Staff first logs in on Mac Chrome (trusted device) and then logs in on iPhone Safari (ordinary)
    const macTrustedLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ username: 'staff', password: 'StrongPass123!', trustDevice: true })
      .expect(200)
    const macCookie = extractCookie(macTrustedLogin, 'passauth_test')

    const phoneLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Safari/605.1')
      .send({ username: 'staff', password: 'StrongPass123!', trustDevice: false })
      .expect(200)
    expect(phoneLogin.status).toBe(200)
    expect(repository.getAccountById(staff.id)?.lastLoginDevice).toBe('iPhone · Safari')

    // Internal module-access with Node fetch UA for the Mac trusted session keeps staff online
    // and syncs active device to Mac · Chrome (never overwriting with node/undici)
    now = Date.parse('2026-12-10T02:05:00.000Z')
    vi.setSystemTime(now)
    await request(app)
      .get('/internal/passauth/module-access/pacta')
      .set('Cookie', macCookie)
      .set('User-Agent', 'undici')
      .expect(200)

    const staffAfterInternal = repository.getAccountById(staff.id)!
    expect(staffAfterInternal.lastLoginDevice).toBe('Mac · Chrome')
    const devAfterInternal = await request(app).get(`/api/passauth/accounts/${staff.id}/trusted-devices`).set('Cookie', adminCookie).expect(200)
    expect(devAfterInternal.body.devices[0].lastActivityAt).toBe(staffAfterInternal.lastActiveAt)

    // Same Asia/Shanghai day (2026-12-10) must NOT create a trusted_session_resume record
    const sameDayResumes = repository.listLoginRecords({ accountId: staff.id, actions: ['trusted_session_resume'] })
    expect(sameDayResumes).toHaveLength(0)

    // Cross into Asia/Shanghai next day 00:05 (2026-12-10T16:05:00.000Z — still Dec 10 in UTC!)
    now = Date.parse('2026-12-10T16:05:00.000Z')
    vi.setSystemTime(now)
    await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', macCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ clientId: 'mac-tab-1' })
      .expect(200)
    // Repeated heartbeats on the same Shanghai day must remain strictly idempotent (still 1 record)
    now = Date.parse('2026-12-10T16:35:00.000Z')
    vi.setSystemTime(now)
    await request(app)
      .get('/internal/passauth/session-identity')
      .set('Cookie', macCookie)
      .set('x-trada-internal-token', 'test-internal-token')
      .set('User-Agent', 'node')
      .expect(200)

    const day2Resumes = repository.listLoginRecords({ accountId: staff.id, actions: ['trusted_session_resume'] })
    expect(day2Resumes).toHaveLength(1)
    expect(day2Resumes[0]).toMatchObject({
      accountId: staff.id,
      action: 'trusted_session_resume',
      deviceName: 'Mac · Chrome',
    })

    // Cross into Asia/Shanghai day 3 (2026-12-12 00:10 Shanghai = 2026-12-11T16:10:00.000Z) -> writes 2nd resume record
    now = Date.parse('2026-12-11T16:10:00.000Z')
    vi.setSystemTime(now)
    await request(app)
      .post('/api/auth/presence/heartbeat')
      .set('Cookie', macCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ clientId: 'mac-tab-1' })
      .expect(200)
    const day3Resumes = repository.listLoginRecords({ accountId: staff.id, actions: ['trusted_session_resume'] })
    expect(day3Resumes).toHaveLength(2)

    // Readonly preview via internal module-access MUST NEVER touch target's online state, lastActiveAt, device, or logs
    const neverLogged = repository.createAccount({
      username: 'never_logged',
      displayName: '未登录成员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })
    repository.setModuleGrant(neverLogged.id, 'pacta', true)
    const freshAdminCookie = await login(app, 'admin', 'StrongPass123!')
    const previewRes = await request(app)
      .post('/api/passauth/readonly-preview')
      .set('Cookie', freshAdminCookie)
      .send({ targetAccountId: neverLogged.id })
      .expect(200)
    const previewCookie = extractCookie(previewRes, READ_ONLY_PREVIEW_COOKIE)

    await request(app)
      .get('/internal/passauth/module-access/pacta')
      .set('Cookie', `${freshAdminCookie}; ${previewCookie}`)
      .expect(200)

    const targetAfterPreview = repository.getAccountById(neverLogged.id)!
    expect(targetAfterPreview.lastActiveAt).toBeNull()
    expect(targetAfterPreview.lastLoginAt).toBeNull()
    expect(targetAfterPreview.lastLoginDevice).toBeNull()
    const presenceAfterPreview = await request(app).get('/api/auth/presence').set('Cookie', freshAdminCookie).expect(200)
    expect(presenceAfterPreview.body.users.map((u: { id: string }) => u.id)).not.toContain(neverLogged.id)
    expect(repository.listLoginRecords({ accountId: neverLogged.id, actions: ['trusted_session_resume'] })).toHaveLength(0)
  })

  it('returns real-time isOnline, feishuBound, roleTemplateName, and templateGrantOverrides across all 8 account write endpoints', async () => {
    const app = await servers.listen(createApp(repository, { sessionCookieName: 'passauth_test' }))
    const admin = repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const adminCookie = await login(app, admin.username, 'StrongPass123!')

    // 1. POST /api/passauth/accounts
    const createRes = await request(app)
      .post('/api/passauth/accounts')
      .set('Cookie', adminCookie)
      .send({ username: 'member1', displayName: '成员一', accountType: 'standard' })
      .expect(201)
    expect(createRes.body.account).toMatchObject({
      isOnline: false,
      feishuBound: false,
      roleTemplateName: null,
      templateGrantOverrides: { extraModules: [], missingModules: [] },
    })
    const memberId = createRes.body.account.id as string
    const tempPassword = createRes.body.credential.password as string

    // Member logs in and heartbeats so isOnline=true
    const memberCookie = await login(app, 'member1', tempPassword)
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', memberCookie).send({ clientId: 'm1' }).expect(200)

    // 2. PATCH /api/passauth/accounts/:id/profile
    const profileRes = await request(app)
      .patch(`/api/passauth/accounts/${memberId}/profile`)
      .set('Cookie', adminCookie)
      .send({ displayName: '成员一改' })
      .expect(200)
    expect(profileRes.body.account).toMatchObject({ isOnline: true, feishuBound: false, roleTemplateName: null })

    // 3. PUT /api/passauth/accounts/:id/platform-role-label
    const labelRes = await request(app)
      .put(`/api/passauth/accounts/${memberId}/platform-role-label`)
      .set('Cookie', adminCookie)
      .send({ roleLabel: '业务岗' })
      .expect(200)
    expect(labelRes.body.account).toMatchObject({ isOnline: true, feishuBound: false, roleTemplateName: null })

    // 4. PUT /api/passauth/accounts/:id/manager
    const managerRes = await request(app)
      .put(`/api/passauth/accounts/${memberId}/manager`)
      .set('Cookie', adminCookie)
      .send({ managerAccountId: admin.id, inOrgTree: true })
      .expect(200)
    expect(managerRes.body.account).toMatchObject({ isOnline: true, feishuBound: false, roleTemplateName: null })

    // 5. PUT /api/passauth/accounts/:id/role-template
    const tplRes = await request(app)
      .post('/api/passauth/role-templates')
      .set('Cookie', adminCookie)
      .send({ name: '测试岗位', moduleKeys: ['folio'] })
      .expect(201)
    const tplAssignRes = await request(app)
      .put(`/api/passauth/accounts/${memberId}/role-template`)
      .set('Cookie', adminCookie)
      .send({ roleTemplateId: tplRes.body.template.id, applyPermissions: false })
      .expect(200)
    expect(tplAssignRes.body.account).toMatchObject({
      isOnline: true,
      feishuBound: false,
      roleTemplateName: '测试岗位',
      templateGrantOverrides: { extraModules: [], missingModules: ['folio'] },
    })

    // 6. POST /api/passauth/accounts/:id/temporary-password -> evicts online
    const tempRes = await request(app)
      .post(`/api/passauth/accounts/${memberId}/temporary-password`)
      .set('Cookie', adminCookie)
      .expect(200)
    expect(tempRes.body.account).toMatchObject({ isOnline: false, feishuBound: false, roleTemplateName: '测试岗位' })

    // 7. POST /api/passauth/accounts/:id/password-reset
    const resetRes = await request(app)
      .post(`/api/passauth/accounts/${memberId}/password-reset`)
      .set('Cookie', adminCookie)
      .send({ newPassword: 'StrongReset2026!', confirmation: 'member1', mustChangePassword: false })
      .expect(200)
    expect(resetRes.body.account).toMatchObject({ isOnline: false, feishuBound: false, roleTemplateName: '测试岗位' })

    // 8. PATCH /api/passauth/accounts/:id/status
    const statusRes = await request(app)
      .patch(`/api/passauth/accounts/${memberId}/status`)
      .set('Cookie', adminCookie)
      .send({ status: 'disabled', confirmation: 'member1' })
      .expect(200)
    expect(statusRes.body.account).toMatchObject({
      isOnline: false,
      feishuBound: false,
      roleTemplateName: '测试岗位',
      templateGrantOverrides: { extraModules: [], missingModules: [] },
    })
  })

  it('evicts warmed-up online presence immediately when the user logs out right after a service restart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = Date.parse('2026-12-11T04:00:00.000Z')
    vi.setSystemTime(now)

    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))
    repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const staff = repository.createAccount({
      username: 'staff_warmup',
      displayName: '预热员工',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })

    const adminCookie = await login(app, 'admin', 'StrongPass123!')
    const staffCookie = await login(app, 'staff_warmup', 'StrongPass123!')

    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', staffCookie).send({ clientId: 'tab-1' }).expect(200)

    // Restart PassAuth 20s later -> staff is warmed up under their real session token_hash
    now += 20_000
    vi.setSystemTime(now)
    const restartedApp = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))

    const beforeLogout = await request(restartedApp).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(beforeLogout.body.accounts.find((a: { id: string }) => a.id === staff.id)?.isOnline).toBe(true)

    // Staff logs out immediately after restart without sending any post-restart heartbeat -> 0ms offline
    await request(restartedApp).post('/api/auth/logout').set('Cookie', staffCookie).expect(200)

    const presenceAfterLogout = await request(restartedApp).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(presenceAfterLogout.body.users.map((u: { id: string }) => u.id)).not.toContain(staff.id)
    const accountsAfterLogout = await request(restartedApp).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(accountsAfterLogout.body.accounts.find((a: { id: string }) => a.id === staff.id)?.isOnline).toBe(false)
  })

  it('does not warm up an ordinary non-trusted session past its 8-hour absolute lifetime on restart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = Date.parse('2026-12-11T00:00:00.000Z')
    vi.setSystemTime(now)

    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))
    repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const staff = repository.createAccount({
      username: 'staff_8h',
      displayName: '长时普通员工',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })

    const staffCookie = await login(app, 'staff_8h', 'StrongPass123!')

    // Keep the ordinary session sliding-refreshed over 7h 59m 50s via /api/auth/me so expires_at stays well in the future
    for (let step = 1; step <= 15; step += 1) {
      now = Date.parse('2026-12-11T00:00:00.000Z') + step * 30 * 60_000
      vi.setSystemTime(now)
      await request(app).get('/api/auth/me').set('Cookie', staffCookie).expect(200)
    }

    now = Date.parse('2026-12-11T00:00:00.000Z') + 8 * 60 * 60_000 - 10_000
    vi.setSystemTime(now)
    await request(app).get('/api/auth/me').set('Cookie', staffCookie).expect(200)
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', staffCookie).send({ clientId: 'tab-8h' }).expect(200)

    // Cross 8 hours + 1 second: getSession rejects the ordinary session despite recent activity & future expires_at
    now = Date.parse('2026-12-11T00:00:00.000Z') + 8 * 60 * 60_000 + 1_000
    vi.setSystemTime(now)
    await request(app).get('/api/auth/session').set('Cookie', staffCookie).expect(401)

    // Service restarts at 8h + 1s (only 11s after last heartbeat, well within 90s TTL) -> must NOT warm up expired session
    const restartedApp = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceNow: () => now,
    }))
    const adminCookie = await login(restartedApp, 'admin', 'StrongPass123!')

    const presence = await request(restartedApp).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(presence.body.users.map((u: { id: string }) => u.id)).not.toContain(staff.id)
    const accounts = await request(restartedApp).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(accounts.body.accounts.find((a: { id: string }) => a.id === staff.id)?.isOnline).toBe(false)
  })

  it('tightens internal-api auxiliary presence to the 8s grace window when the sole browser tab leaves, while keeping multi-tab sessions online', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = Date.parse('2026-12-11T05:00:00.000Z')
    vi.setSystemTime(now)

    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceLeaveGraceMs: 8_000,
      onlinePresenceNow: () => now,
    }))
    repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const staff = repository.createAccount({
      username: 'staff_leave',
      displayName: '单页签员工',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: false,
    })
    repository.setModuleGrant(staff.id, 'pacta', true)

    const adminCookie = await login(app, 'admin', 'StrongPass123!')
    const staffCookie = await login(app, 'staff_leave', 'StrongPass123!')

    // Sole browser tab heartbeats and triggers sub-app internal module-access (creates internal-api entry with 90s TTL)
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', staffCookie).send({ clientId: 'sole-tab' }).expect(200)
    await request(app).get('/internal/passauth/module-access/pacta').set('Cookie', staffCookie).expect(200)

    // Sole tab closes -> leave tightens both sole-tab and internal-api to the 8s grace window
    await request(app).post('/api/auth/presence/leave').set('Cookie', staffCookie).send({ clientId: 'sole-tab' }).expect(200)

    // Within 8s grace window (4s): still online to absorb cross-app navigation
    now += 4_000
    vi.setSystemTime(now)
    const withinGrace = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(withinGrace.body.users.map((u: { id: string }) => u.id)).toContain(staff.id)

    // Past 8s grace window (8,001ms total): cleanly offline, not kept alive by internal-api's 90s TTL
    now += 4_001
    vi.setSystemTime(now)
    const pastGrace = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(pastGrace.body.users.map((u: { id: string }) => u.id)).not.toContain(staff.id)
    const accountsPastGrace = await request(app).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(accountsPastGrace.body.accounts.find((a: { id: string }) => a.id === staff.id)?.isOnline).toBe(false)

    // Multi-tab scenario: tab-a and tab-b plus internal-api; closing only tab-a keeps session online past 8s
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', staffCookie).send({ clientId: 'tab-a' }).expect(200)
    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', staffCookie).send({ clientId: 'tab-b' }).expect(200)
    await request(app).get('/internal/passauth/module-access/pacta').set('Cookie', staffCookie).expect(200)
    await request(app).post('/api/auth/presence/leave').set('Cookie', staffCookie).send({ clientId: 'tab-a' }).expect(200)

    now += 9_000
    vi.setSystemTime(now)
    const oneTabLeft = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(oneTabLeft.body.users.map((u: { id: string }) => u.id)).toContain(staff.id)

    // Closing the last remaining tab-b tightens internal-api as well -> offline after 8,001ms
    await request(app).post('/api/auth/presence/leave').set('Cookie', staffCookie).send({ clientId: 'tab-b' }).expect(200)
    now += 8_001
    vi.setSystemTime(now)
    const allTabsClosed = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(allTabsClosed.body.users.map((u: { id: string }) => u.id)).not.toContain(staff.id)
  })

  it('tightens password-change rotation auxiliary presence to 8s grace when a newcomer closes their sole tab after forced password change', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = Date.parse('2026-12-11T06:00:00.000Z')
    vi.setSystemTime(now)

    const app = await servers.listen(createApp(repository, {
      sessionCookieName: 'passauth_test',
      onlinePresenceTtlMs: 90_000,
      onlinePresenceLeaveGraceMs: 8_000,
      onlinePresenceNow: () => now,
    }))
    repository.createAccount({
      username: 'admin',
      displayName: '管理员',
      passwordHash: hashPassword('StrongPass123!'),
      status: 'active',
      isPlatformAdmin: true,
    })
    const newcomer = repository.createAccount({
      username: 'newbie_pw_leave',
      displayName: '改密新员工',
      passwordHash: hashPassword('TempPass123456!'),
      status: 'active',
      isPlatformAdmin: false,
      mustChangePassword: true,
    })
    repository.setModuleGrant(newcomer.id, 'pacta', true)

    const adminCookie = await login(app, 'admin', 'StrongPass123!')
    const tempCookie = await login(app, 'newbie_pw_leave', 'TempPass123456!')

    // Forced password change rotates session and records server-side auxiliary password-change presence
    const pwRes = await request(app)
      .post('/api/auth/password')
      .set('Cookie', tempCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ currentPassword: 'TempPass123456!', newPassword: 'FormalPassword2026!', trustDevice: true })
      .expect(200)
    const freshCookie = extractCookie(pwRes, 'passauth_test')

    // Case A: sole tab closes right after password change (even before any post-change heartbeat) -> offline after 8,001ms
    await request(app).post('/api/auth/presence/leave').set('Cookie', freshCookie).send({ clientId: 'pw-tab' }).expect(200)
    now += 4_000
    vi.setSystemTime(now)
    const stillInGraceA = await request(app).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(stillInGraceA.body.accounts.find((a: { id: string }) => a.id === newcomer.id)?.isOnline).toBe(true)

    now += 4_001
    vi.setSystemTime(now)
    const offlineAfterGraceA = await request(app).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(offlineAfterGraceA.body.accounts.find((a: { id: string }) => a.id === newcomer.id)?.isOnline).toBe(false)

    // Case B: after another password change rotation, sole tab heartbeats + hits sub-app internal module-access, then leaves -> offline at 8,001ms
    const pwRes2 = await request(app)
      .post('/api/auth/password')
      .set('Cookie', freshCookie)
      .set('User-Agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0')
      .send({ currentPassword: 'FormalPassword2026!', newPassword: 'FormalPassword2027!', trustDevice: true })
      .expect(200)
    const rotatedCookie = extractCookie(pwRes2, 'passauth_test')

    await request(app).post('/api/auth/presence/heartbeat').set('Cookie', rotatedCookie).send({ clientId: 'sole-newbie-tab' }).expect(200)
    await request(app).get('/internal/passauth/module-access/pacta').set('Cookie', rotatedCookie).expect(200)
    await request(app).post('/api/auth/presence/leave').set('Cookie', rotatedCookie).send({ clientId: 'sole-newbie-tab' }).expect(200)

    now += 8_001
    vi.setSystemTime(now)
    const offlineAfterGraceB = await request(app).get('/api/passauth/accounts').set('Cookie', adminCookie).expect(200)
    expect(offlineAfterGraceB.body.accounts.find((a: { id: string }) => a.id === newcomer.id)?.isOnline).toBe(false)
    const presenceB = await request(app).get('/api/auth/presence').set('Cookie', adminCookie).expect(200)
    expect(presenceB.body.users.map((u: { id: string }) => u.id)).not.toContain(newcomer.id)
  })
})
