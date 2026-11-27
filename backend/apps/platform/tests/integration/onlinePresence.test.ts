import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

    // Closing Alice's remaining tab takes Alice offline immediately and records lastOnlineAt
    now += 15_000
    await request(app)
      .post('/api/auth/presence/leave')
      .set('Cookie', aliceCookie)
      .send({ clientId: 'alice-tab-2' })
      .expect(200)
    const afterAllAliceTabsClosed = await request(app)
      .get('/api/auth/presence')
      .set('Cookie', bobCookie)
      .expect(200)
    expect(afterAllAliceTabsClosed.body).toEqual({
      onlineCount: 1,
      users: [{ id: bob.id, name: '李四' }],
      recentOfflineUsers: [{ id: alice.id, name: '张三', lastOnlineAt: new Date(now).toISOString() }],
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
})
