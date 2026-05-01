import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { hashPassword, verifyPassword } from '../auth/password.js'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import { migratePlatformDatabase } from './migrate.js'

export type PlatformAccountStatus = 'active' | 'disabled'

export interface PlatformAccount {
  id: string
  username: string
  passwordHash: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  createdAt: string
  updatedAt: string
}

export interface PublicPlatformAccount {
  id: string
  username: string
  status: PlatformAccountStatus
  isPlatformAdmin: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateAccountInput {
  username: string
  passwordHash: string
  status?: PlatformAccountStatus
  isPlatformAdmin?: boolean
}

export interface PlatformRepository {
  close(): void
  createAccount(input: CreateAccountInput): PlatformAccount
  authenticateAccount(username: string, password: string): PlatformAccount | null
  createSession(accountId: string): string
  getAccountBySessionToken(token: string): PlatformAccount | null
  getAccountByUsername(username: string): PlatformAccount | null
  revokeSessionsForAccount(accountId: string): void
  revokeSessionToken(token: string): void
  setAccountPassword(accountId: string, password: string): PlatformAccount
}

interface CreateRepositoryOptions {
  sqlitePath: string
}

interface AccountRow {
  id: string
  username: string
  password_hash: string
  status: PlatformAccountStatus
  is_platform_admin: 0 | 1
  created_at: string
  updated_at: string
}

function nowIso(): string {
  return new Date().toISOString()
}

function createId(prefix: string): string {
  return `${prefix}-${randomUUID()}`
}

function toAccount(row: AccountRow): PlatformAccount {
  return {
    id: row.id,
    username: row.username,
    passwordHash: row.password_hash,
    status: row.status,
    isPlatformAdmin: row.is_platform_admin === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toPublicAccount(account: PlatformAccount): PublicPlatformAccount {
  return {
    id: account.id,
    username: account.username,
    status: account.status,
    isPlatformAdmin: account.isPlatformAdmin,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  }
}

export function createRepository({ sqlitePath }: CreateRepositoryOptions): PlatformRepository {
  const db = new DatabaseSync(sqlitePath)
  migratePlatformDatabase(db)

  function getAccountById(accountId: string): PlatformAccount | null {
    const row = db.prepare('select * from shared_accounts where id = ?').get(accountId) as AccountRow | undefined

    return row ? toAccount(row) : null
  }

  return {
    close() {
      db.close()
    },

    createAccount(input) {
      const createdAt = nowIso()
      const account: PlatformAccount = {
        id: createId('auth-user'),
        username: input.username.trim(),
        passwordHash: input.passwordHash,
        status: input.status ?? 'active',
        isPlatformAdmin: input.isPlatformAdmin ?? false,
        createdAt,
        updatedAt: createdAt,
      }

      db.prepare(
        `insert into shared_accounts (
          id,
          username,
          password_hash,
          status,
          is_platform_admin,
          created_at,
          updated_at
        ) values (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        account.id,
        account.username,
        account.passwordHash,
        account.status,
        account.isPlatformAdmin ? 1 : 0,
        account.createdAt,
        account.updatedAt,
      )

      return account
    },

    authenticateAccount(username, password) {
      const account = this.getAccountByUsername(username)

      if (!account || account.status !== 'active' || !verifyPassword(password, account.passwordHash)) {
        return null
      }

      return account
    },

    createSession(accountId) {
      const account = getAccountById(accountId)

      if (!account || account.status !== 'active') {
        throw new Error('Cannot create a session for an inactive platform account')
      }

      const token = createSessionToken()
      const createdAt = nowIso()
      const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString()

      db.prepare(
        `insert into shared_sessions (
          id,
          account_id,
          token_hash,
          created_at,
          expires_at,
          revoked_at
        ) values (?, ?, ?, ?, ?, null)`,
      ).run(createId('session'), accountId, hashSessionToken(token), createdAt, expiresAt)

      return token
    },

    getAccountBySessionToken(token) {
      if (!token) {
        return null
      }

      const row = db
        .prepare(
          `select shared_accounts.*
           from shared_sessions
           join shared_accounts on shared_accounts.id = shared_sessions.account_id
           where shared_sessions.token_hash = ?
             and shared_sessions.revoked_at is null
             and shared_sessions.expires_at > ?
             and shared_accounts.status = 'active'`,
        )
        .get(hashSessionToken(token), nowIso()) as AccountRow | undefined

      return row ? toAccount(row) : null
    },

    getAccountByUsername(username) {
      const normalized = username.trim()
      const row = db.prepare('select * from shared_accounts where username = ?').get(normalized) as
        | AccountRow
        | undefined

      return row ? toAccount(row) : null
    },

    revokeSessionsForAccount(accountId) {
      db.prepare(
        `update shared_sessions
         set revoked_at = ?
         where account_id = ? and revoked_at is null`,
      ).run(nowIso(), accountId)
    },

    revokeSessionToken(token) {
      if (!token) {
        return
      }

      db.prepare(
        `update shared_sessions
         set revoked_at = ?
         where token_hash = ? and revoked_at is null`,
      ).run(nowIso(), hashSessionToken(token))
    },

    setAccountPassword(accountId, password) {
      const updatedAt = nowIso()

      db.prepare('update shared_accounts set password_hash = ?, updated_at = ? where id = ?').run(
        hashPassword(password),
        updatedAt,
        accountId,
      )

      const account = getAccountById(accountId)

      if (!account) {
        throw new Error('Platform account not found')
      }

      return account
    },
  }
}
