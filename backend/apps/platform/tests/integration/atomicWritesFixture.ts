import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'

import { hashPassword } from '../../server/auth/password'
import { createRepository, type PlatformRepository } from '../../server/db/repository'

export function createAtomicWritesFixture(getState: () => { sqlitePath: string; repository: PlatformRepository }) {
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function installAuditFailure(action: string) {
  const { sqlitePath } = getState()
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    create trigger fail_${action.replaceAll('-', '_')}_audit
    before insert on platform_audit_logs
    when new.action = '${action.replaceAll("'", "''")}'
    begin
      select raise(abort, 'credential=secret forced audit failure');
    end;
  `)
  db.close()
}

function countRows(tableName: 'shared_sessions' | 'permission_debug_sessions' | 'readonly_preview_sessions') {
  const { sqlitePath } = getState()
  const db = new DatabaseSync(sqlitePath)
  const row = db.prepare(`select count(*) as count from ${tableName}`).get() as { count: number }
  db.close()
  return row.count
}

function createAccount(
  username: string,
  options: { password?: string; status?: 'active' | 'disabled'; isPlatformAdmin?: boolean } = {},
) {
  const { repository } = getState()
  return repository.createAccount({
    username,
    passwordHash: hashPassword(options.password ?? 'correct-password'),
    status: options.status ?? 'active',
    isPlatformAdmin: options.isPlatformAdmin ?? false,
  })
}

function createUnserializedRepository() {
  const { sqlitePath } = getState()
  return createRepository({
    sqlitePath,
    // These tests exercise the repository CAS/compensation defence against a
    // legacy or otherwise non-cooperating process that does not take the lock.
    adminOperationLock: {
      runExclusive: (operation) => operation(),
      close() {},
    },
  })
}

async function login(agent: request.Agent, username: string, password = 'correct-password') {
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
}

  return { deferred, installAuditFailure, countRows, createAccount, createUnserializedRepository, login }
}
