import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from '../../server/createApp'
import { migratePlatformDatabase } from '../../server/db/migrate'
import { createRepository, toPublicAccount, type PlatformRepository } from '../../server/db/repository'
import { createTestServerRegistry } from '../fixtures/testServer'

const route = '/api/auth/preferences/theme'
const servers = createTestServerRegistry()
let directory: string
let repository: PlatformRepository
let server: Awaited<ReturnType<typeof servers.listen>>
let accountA: string
let accountB: string
let cookieA: string
let cookieB: string

const expectedHeader = 'X-Trada-Expected-Account'
const revisionHeader = 'X-Trada-Theme-Revision'
function themeGet(cookie: string, expectedAccount: string) {
  return request(server).get(route).set('Cookie', cookie).set(expectedHeader, expectedAccount)
}
function themePut(cookie: string, expectedAccount: string, revision = 0) {
  return request(server).put(route).set('Cookie', cookie).set(expectedHeader, expectedAccount).set(revisionHeader, String(revision))
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'platform-theme-preference-'))
  repository = createRepository({ sqlitePath: join(directory, 'platform.sqlite') })
  accountA = repository.createAccount({ username: 'theme-a', passwordHash: 'unused-fixture', isPlatformAdmin: true }).id
  accountB = repository.createAccount({ username: 'theme-b', passwordHash: 'unused-fixture' }).id
  cookieA = `passauth_session=${repository.createSession(accountA)}`
  cookieB = `passauth_session=${repository.createSession(accountB)}`
  server = await servers.listen(createApp(repository))
})

afterEach(async () => {
  await servers.closeAll()
  repository.close()
  await rm(directory, { recursive: true, force: true })
})

describe('own theme preference', () => {
  it('defaults both accounts and writes only the current session account', async () => {
    expect((await themeGet(cookieA, accountA).expect(200)).body).toEqual({ theme: 'turquoise', revision: 0 })
    expect((await themeGet(cookieB, accountB).expect(200)).body).toEqual({ theme: 'turquoise', revision: 0 })
    const saved = await themePut(cookieB, accountB).send({ theme: 'indigo' }).expect(200)
    expect(saved.body).toEqual({ theme: 'indigo', revision: 1 })
    expect(saved.headers['cache-control']).toBe('no-store')
    expect((await themeGet(cookieB, accountB).expect(200)).body).toEqual({ theme: 'indigo', revision: 1 })
    const other = await themeGet(cookieA, accountA).expect(200)
    expect(other.body).toEqual({ theme: 'turquoise', revision: 0 })
    expect(other.headers['cache-control']).toBe('no-store')
    expect(toPublicAccount(repository.getAccountById(accountB)!)).not.toHaveProperty('themePreference')
  })

  it('rejects invalid bodies, foreign account ids, anonymous and forbidden origins without changing data', async () => {
    for (const body of [{ theme: 'unknown' }, { theme: 'indigo', accountId: accountA }, { theme: null }, [], {}]) {
      await themePut(cookieB, accountB).send(body).expect(400)
    }
    await themePut(cookieB, accountB).set('Origin', 'https://untrusted.invalid').send({ theme: 'graphite' }).expect(403)
    await request(server).get(route).expect(401)
    await request(server).put(route).send({ theme: 'graphite' }).expect(401)
    expect((await themeGet(cookieB, accountB).expect(200)).body).toEqual({ theme: 'turquoise', revision: 0 })
  })

  it('requires one well-shaped expected-account header before reading or writing', async () => {
    const missingGet = await request(server).get(route).set('Cookie', cookieA).expect(400)
    const missingPut = await request(server).put(route).set('Cookie', cookieA).send({ theme: 'indigo' }).expect(400)
    expect(missingGet.headers['cache-control']).toBe('no-store')
    expect(missingPut.headers['cache-control']).toBe('no-store')
    for (const malformed of ['', 'has a space', `${accountA},${accountB}`, 'x'.repeat(129)]) {
      await request(server).get(route).set('Cookie', cookieA).set(expectedHeader, malformed).expect(400)
      await request(server).put(route).set('Cookie', cookieA).set(expectedHeader, malformed).send({ theme: 'indigo' }).expect(400)
    }
    await request(server).get(route).set('Cookie', cookieA).set(expectedHeader, [accountA, accountA]).expect(400)
    expect(repository.getThemePreference(accountA)).toEqual({ theme: 'turquoise', revision: 0 })
  })

  it('requires one non-negative safe-integer revision header for writes', async () => {
    await request(server).put(route).set('Cookie', cookieA).set(expectedHeader, accountA)
      .send({ theme: 'indigo' }).expect(400)
    for (const malformed of ['', '-1', '01', '1.0', '9007199254740992', 'NaN']) {
      await request(server).put(route).set('Cookie', cookieA).set(expectedHeader, accountA)
        .set(revisionHeader, malformed).send({ theme: 'indigo' }).expect(400)
    }
    await request(server).put(route).set('Cookie', cookieA).set(expectedHeader, accountA)
      .set(revisionHeader, ['0', '0']).send({ theme: 'indigo' }).expect(400)
    expect(repository.getThemePreference(accountA)).toEqual({ theme: 'turquoise', revision: 0 })
  })

  it('rejects a delayed old write after newer revisions without changing the chosen theme', async () => {
    expect((await themePut(cookieA, accountA, 0).send({ theme: 'indigo' }).expect(200)).body)
      .toEqual({ theme: 'indigo', revision: 1 })
    expect((await themePut(cookieA, accountA, 1).send({ theme: 'graphite' }).expect(200)).body)
      .toEqual({ theme: 'graphite', revision: 2 })
    const delayed = await themePut(cookieA, accountA, 0).send({ theme: 'terracotta' }).expect(409)
    expect(delayed.body).toEqual({ message: '主题设置已变化，请重新读取后再试', code: 'THEME_REVISION_CONFLICT' })
    expect(delayed.headers['cache-control']).toBe('no-store')
    expect((await themeGet(cookieA, accountA).expect(200)).body).toEqual({ theme: 'graphite', revision: 2 })
  })

  it('allows exactly one of two concurrent writes with the same expected revision', async () => {
    const responses = await Promise.all([
      themePut(cookieA, accountA, 0).send({ theme: 'indigo' }),
      themePut(cookieA, accountA, 0).send({ theme: 'terracotta' }),
    ])
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
    expect(responses.find(({ status }) => status === 409)?.body.code).toBe('THEME_REVISION_CONFLICT')
    const winner = responses.find(({ status }) => status === 200)!.body
    expect(winner.revision).toBe(1)
    expect((await themeGet(cookieA, accountA).expect(200)).body).toEqual(winner)
  })

  it('rejects an old A controller after the browser cookie changes to B without exposing or changing B', async () => {
    await themePut(cookieA, accountA).send({ theme: 'terracotta' }).expect(200)
    await themePut(cookieB, accountB).send({ theme: 'indigo' }).expect(200)

    const staleGet = await themeGet(cookieB, accountA).expect(401)
    const stalePut = await themePut(cookieB, accountA).send({ theme: 'graphite' }).expect(401)
    const htmlAcceptGet = await themeGet(cookieB, accountA).set('Accept', 'text/html').expect(401)
    for (const response of [staleGet, stalePut, htmlAcceptGet]) {
      expect(response.body).toEqual({ message: '登录身份已变化，请重新登录', code: 'SESSION_IDENTITY_CHANGED' })
      expect(response.headers['cache-control']).toBe('no-store')
      expect(JSON.stringify(response.body)).not.toContain(accountB)
      expect(JSON.stringify(response.body)).not.toContain('indigo')
    }
    expect(repository.getThemePreference(accountA)).toEqual({ theme: 'terracotta', revision: 1 })
    expect(repository.getThemePreference(accountB)).toEqual({ theme: 'indigo', revision: 1 })
    expect((await themeGet(cookieB, accountB).expect(200)).body).toEqual({ theme: 'indigo', revision: 1 })

    // A new session for the same account still satisfies the identity precondition.
    const secondCookieA = `passauth_session=${repository.createSession(accountA)}`
    expect((await themeGet(secondCookieA, accountA).expect(200)).body).toEqual({ theme: 'terracotta', revision: 1 })
  })

  it('keeps password and account-state gates and refuses preview reads and writes', async () => {
    const forced = repository.createAccount({ username: 'theme-forced', passwordHash: 'unused-fixture', mustChangePassword: true })
    const forcedCookie = `passauth_session=${repository.createSession(forced.id)}`
    await themeGet(forcedCookie, forced.id).expect(401)
    await themePut(forcedCookie, forced.id).send({ theme: 'indigo' }).expect(401)

    const started = await request(server).post('/api/passauth/readonly-preview')
      .set('Cookie', cookieA).send({ targetAccountId: accountB }).expect(200)
    const previewCookie = (started.headers['set-cookie'] as unknown as string[])
      .find((value) => value.startsWith('passauth_readonly_preview='))!.split(';')[0]
    const previewSession = `${cookieA}; ${previewCookie}`
    await themeGet(previewSession, accountA).expect(403)
    await themePut(previewSession, accountA).send({ theme: 'terracotta' }).expect(403)
    expect((await themeGet(cookieA, accountA).expect(200)).body).toEqual({ theme: 'turquoise', revision: 0 })

    repository.setAccountStatus(accountB, 'disabled')
    await themeGet(cookieB, accountB).expect(401)
    await themePut(cookieB, accountB).send({ theme: 'indigo' }).expect(401)
  })
})

describe('additive theme migration', () => {
  it('upgrades an old account table, preserves a chosen theme on rerun, and leaves old SQL usable', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`create table shared_accounts (
        id text primary key, username text not null unique, display_name text not null default '',
        platform_display_label text not null default '', password_hash text not null,
        status text not null check (status in ('active', 'disabled')),
        is_platform_admin integer not null default 0, must_change_password integer not null default 0,
        created_at text not null, updated_at text not null
      );`)
      db.prepare(`insert into shared_accounts (id, username, password_hash, status, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?)`).run('old-account', 'legacy', 'unused-fixture', 'active', '2026-01-01', '2026-01-01')
      migratePlatformDatabase(db)
      expect(db.prepare('select theme_preference as theme, theme_revision as revision from shared_accounts where id = ?').get('old-account'))
        .toEqual({ theme: 'turquoise', revision: 0 })
      db.prepare('update shared_accounts set theme_preference = ?, theme_revision = ? where id = ?').run('terracotta', 7, 'old-account')
      migratePlatformDatabase(db)
      expect(db.prepare('select theme_preference as theme, theme_revision as revision from shared_accounts where id = ?').get('old-account'))
        .toEqual({ theme: 'terracotta', revision: 7 })
      db.prepare('update shared_accounts set display_name = ? where id = ?').run('Legacy user', 'old-account')
      expect(db.prepare('select display_name as name from shared_accounts where id = ?').get('old-account')).toEqual({ name: 'Legacy user' })
      db.prepare('update shared_accounts set theme_preference = ? where id = ?').run('indigo', 'old-account')
      expect(db.prepare('select theme_preference as theme, theme_revision as revision from shared_accounts where id = ?').get('old-account'))
        .toEqual({ theme: 'indigo', revision: 7 })
      db.prepare(`insert into shared_accounts (id, username, password_hash, status, created_at, updated_at)
        values (?, ?, ?, ?, ?, ?)`).run('new-from-old-code', 'legacy-new', 'unused-fixture', 'active', '2026-01-02', '2026-01-02')
      expect(db.prepare('select theme_preference as theme, theme_revision as revision from shared_accounts where id = ?').get('new-from-old-code'))
        .toEqual({ theme: 'turquoise', revision: 0 })
    } finally {
      db.close()
    }
  })
})
