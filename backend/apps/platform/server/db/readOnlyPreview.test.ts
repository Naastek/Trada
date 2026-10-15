import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepository, type PlatformRepository } from './repository.js'
import { hashSessionToken } from '../auth/session.js'
import { migratePlatformDatabase } from './migrate.js'
import { READ_ONLY_PREVIEW_TTL_MS } from './readOnlyPreview.js'

let directory: string
let repository: PlatformRepository
let db: DatabaseSync
let admin: string
let target: string
let login: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'trada-preview-test-'))
  const sqlitePath = join(directory, 'platform.sqlite')
  repository = createRepository({ sqlitePath })
  db = new DatabaseSync(sqlitePath)
  admin = repository.createAccount({ username: 'preview-admin', passwordHash: 'unused-fixture', status: 'active', isPlatformAdmin: true }).id
  target = repository.createAccount({ username: 'preview-target', passwordHash: 'unused-fixture', status: 'active', isPlatformAdmin: false }).id
  login = repository.createSession(admin)
})
afterEach(() => { vi.useRealTimers(); db.close(); repository.close(); rmSync(directory, { recursive: true, force: true }) })

describe('login-bound read-only preview sessions', () => {
  it('stores only a token hash, binds the original login and records both identities', () => {
    const started = repository.readonlyPreview().start(login, target)
    expect(repository.readonlyPreview().resolve(started.token, login)).toEqual(started.session)
    expect(Date.parse(started.session.expiresAt) - Date.parse(started.session.createdAt)).toBe(READ_ONLY_PREVIEW_TTL_MS)
    const row = db.prepare('select * from readonly_preview_sessions').get()!
    expect(row.token_hash).toBe(hashSessionToken(started.token))
    expect(JSON.stringify(row)).not.toContain(started.token)
    const audit = repository.listAuditLogs().find((entry) => entry.action === 'start_readonly_preview')!
    expect(audit).toMatchObject({ actorAccountId: admin, targetAccountId: target, detail: { previewId: started.session.id, dataScope: 'existing_access_intersection' } })
    expect(JSON.stringify(audit)).not.toContain(started.token)
    expect(repository.readonlyPreview().resolve(started.token, repository.createSession(admin))).toBeNull()
    expect(repository.readonlyPreview().resolve(started.token, repository.createSession(target))).toBeNull()
  })

  it.each(['ordinary', 'self', 'missing', 'disabled', 'password-change'])('rejects invalid launch: %s', (scenario) => {
    if (scenario === 'disabled') db.prepare("update shared_accounts set status='disabled' where id=?").run(target)
    if (scenario === 'password-change') db.prepare('update shared_accounts set must_change_password=1 where id=?').run(admin)
    expect(() => repository.readonlyPreview().start(scenario === 'ordinary' ? repository.createSession(target) : login,
      scenario === 'self' ? admin : scenario === 'missing' ? 'missing' : target)).toThrow()
    expect(db.prepare('select count(*) as n from readonly_preview_sessions').get()!.n).toBe(0)
  })

  it.each(['logout', 'idle', 'absolute', 'admin-disabled', 'demoted', 'target-disabled', 'expired'])('rechecks current authority: %s', (scenario) => {
    const started = repository.readonlyPreview().start(login, target)
    if (scenario === 'logout') repository.revokeSessionToken(login)
    if (scenario === 'idle') db.prepare("update shared_sessions set last_activity_at='2000-01-01T00:00:00Z'").run()
    if (scenario === 'absolute') db.prepare("update shared_sessions set created_at='2000-01-01T00:00:00Z'").run()
    if (scenario === 'admin-disabled') db.prepare("update shared_accounts set status='disabled' where id=?").run(admin)
    if (scenario === 'demoted') db.prepare('update shared_accounts set is_platform_admin=0 where id=?').run(admin)
    if (scenario === 'target-disabled') db.prepare("update shared_accounts set status='disabled' where id=?").run(target)
    if (scenario === 'expired') { vi.useFakeTimers(); vi.setSystemTime(new Date(started.session.expiresAt)) }
    expect(repository.readonlyPreview().resolve(started.token, login)).toBeNull()
  })

  it('switching revokes the previous preview only for this login', () => {
    const otherLogin = repository.createSession(admin)
    const other = repository.readonlyPreview().start(otherLogin, target)
    const old = repository.readonlyPreview().start(login, target)
    const next = repository.readonlyPreview().start(login, target)
    expect(repository.readonlyPreview().resolve(old.token, login)).toBeNull()
    expect(repository.readonlyPreview().resolve(next.token, login)).not.toBeNull()
    expect(repository.readonlyPreview().resolve(other.token, otherLogin)).not.toBeNull()
    expect(repository.listAuditLogs()).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'end_readonly_preview', detail: { previewId: old.session.id, reason: 'replaced' } })]))
  })

  it('exit is idempotent and cannot revoke another login session', () => {
    const started = repository.readonlyPreview().start(login, target)
    repository.readonlyPreview().end(started.token, repository.createSession(admin))
    expect(repository.readonlyPreview().resolve(started.token, login)).not.toBeNull()
    repository.readonlyPreview().end(started.token, login)
    repository.readonlyPreview().end(started.token, login)
    expect(repository.readonlyPreview().resolve(started.token, login)).toBeNull()
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'end_readonly_preview')).toHaveLength(1)
  })

  it('audit failure rolls back replacement and issuance atomically', () => {
    const old = repository.readonlyPreview().start(login, target)
    db.exec("create trigger fail_preview_audit before insert on platform_audit_logs when new.action='start_readonly_preview' begin select raise(abort,'fixture audit failure'); end")
    expect(() => repository.readonlyPreview().start(login, target)).toThrow()
    expect(repository.readonlyPreview().resolve(old.token, login)).not.toBeNull()
    expect(db.prepare('select count(*) as n from readonly_preview_sessions').get()!.n).toBe(1)
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'end_readonly_preview')).toHaveLength(0)
  })

  it('audit failure rolls back exit and repeated migration preserves active sessions', () => {
    const started = repository.readonlyPreview().start(login, target)
    migratePlatformDatabase(db)
    migratePlatformDatabase(db)
    db.exec("create trigger fail_preview_exit_audit before insert on platform_audit_logs when new.action='end_readonly_preview' begin select raise(abort,'fixture audit failure'); end")
    expect(() => repository.readonlyPreview().end(started.token, login)).toThrow()
    expect(repository.readonlyPreview().resolve(started.token, login)).toEqual(started.session)
  })
})
