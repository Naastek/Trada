import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { createSessionToken, hashSessionToken } from '../auth/session.js'
import type { AuditLogInput, PlatformAccount } from './repository.js'

export const READ_ONLY_PREVIEW_TTL_MS = 15 * 60 * 1000

export interface PreviewSession {
  id: string
  actorAccountId: string
  targetAccountId: string
  createdAt: string
  expiresAt: string
}

export class PreviewSessionError extends Error {
  readonly status = 403
  constructor() { super('只读模拟会话不可用，请退出后重试') }
}

interface SessionRow {
  id: string
  actor_account_id: string
  target_account_id: string
  created_at: string
  expires_at: string
}

export interface ReadOnlyPreviewStore {
  start(loginToken: string, targetAccountId: string): { token: string; session: PreviewSession }
  resolve(token: string, loginToken: string): PreviewSession | null
  end(token: string, loginToken: string): void
}

/** Owns identity/session state only. Data scopes and read authorization remain in each app. */
export function createReadOnlyPreviewStore(options: {
  assertAvailable: () => void
  db: DatabaseSync
  transaction: <T>(work: () => T) => T
  authenticatedAccount: (token: string) => PlatformAccount | null
  accountById: (id: string) => PlatformAccount | null
  audit: (input: AuditLogInput) => unknown
}): ReadOnlyPreviewStore {
  const { db, transaction, authenticatedAccount, accountById, audit } = options
  const fromRow = (row: SessionRow): PreviewSession => ({
    id: row.id, actorAccountId: row.actor_account_id, targetAccountId: row.target_account_id,
    createdAt: row.created_at, expiresAt: row.expires_at,
  })
  function boundRow(token: string, loginToken: string): SessionRow | undefined {
    options.assertAvailable()
    if (!token || !loginToken) return undefined
    return db.prepare(`select p.id, p.actor_account_id, p.target_account_id, p.created_at, p.expires_at
      from readonly_preview_sessions p join shared_sessions s on s.id=p.login_session_id
      where p.token_hash=? and s.token_hash=? and p.revoked_at is null`)
      .get(hashSessionToken(token), hashSessionToken(loginToken)) as SessionRow | undefined
  }
  return {
    start(loginToken, targetAccountId) {
      return transaction(() => {
        const actor = authenticatedAccount(loginToken)
        const target = accountById(targetAccountId)
        if (!actor?.isPlatformAdmin || actor.mustChangePassword || !target || target.status !== 'active' ||
          target.mustChangePassword || actor.id === target.id) throw new PreviewSessionError()
        const login = db.prepare('select id from shared_sessions where token_hash=? and account_id=?')
          .get(hashSessionToken(loginToken), actor.id) as { id: string } | undefined
        if (!login) throw new PreviewSessionError()
        const now = Date.now()
        const session: PreviewSession = {
          id: `readonly-preview-${randomUUID()}`, actorAccountId: actor.id, targetAccountId: target.id,
          createdAt: new Date(now).toISOString(), expiresAt: new Date(now + READ_ONLY_PREVIEW_TTL_MS).toISOString(),
        }
        const token = createSessionToken()
        const previous = db.prepare('select id,target_account_id from readonly_preview_sessions where login_session_id=? and revoked_at is null')
          .all(login.id) as Array<{ id: string; target_account_id: string }>
        db.prepare('update readonly_preview_sessions set revoked_at=? where login_session_id=? and revoked_at is null')
          .run(session.createdAt, login.id)
        for (const old of previous) audit({ actorAccountId: actor.id, targetAccountId: old.target_account_id,
          action: 'end_readonly_preview', detail: { previewId: old.id, reason: 'replaced' } })
        db.prepare(`insert into readonly_preview_sessions
          (id,actor_account_id,target_account_id,login_session_id,token_hash,created_at,expires_at)
          values (?,?,?,?,?,?,?)`).run(session.id, actor.id, target.id, login.id, hashSessionToken(token), session.createdAt, session.expiresAt)
        audit({ actorAccountId: actor.id, targetAccountId: target.id, action: 'start_readonly_preview',
          detail: { previewId: session.id, expiresAt: session.expiresAt, dataScope: 'existing_access_intersection' } })
        return { token, session }
      })
    },
    resolve(token, loginToken) {
      const row = boundRow(token, loginToken)
      if (!row || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) return null
      const actor = authenticatedAccount(loginToken)
      const target = accountById(row.target_account_id)
      if (!actor?.isPlatformAdmin || actor.mustChangePassword || actor.id !== row.actor_account_id ||
        !target || target.status !== 'active' || target.mustChangePassword) return null
      return fromRow(row)
    },
    end(token, loginToken) {
      transaction(() => {
        // Allow cleanup after expiry/demotion, but only for the original login session.
        const row = boundRow(token, loginToken)
        if (!row) return
        db.prepare('update readonly_preview_sessions set revoked_at=? where id=? and revoked_at is null')
          .run(new Date().toISOString(), row.id)
        audit({ actorAccountId: row.actor_account_id, targetAccountId: row.target_account_id,
          action: 'end_readonly_preview', detail: { previewId: row.id, reason: 'exit' } })
      })
    },
  }
}
