import crypto from 'node:crypto'

import { HttpError } from '../../shared/errors.js'
import type { PlatformAuthRequestContext, Queryable } from '../../shared/types.js'

export const RESTORE_REAUTH_ERROR_CODE = 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE'
export const RESTORE_REAUTH_ERROR_MESSAGE = '数据恢复后需要重新登录 PassAuth 才能继续修改'

export type RestoreSessionReauthBlock = PlatformAuthRequestContext & {
  restoreJobId: string
  stokaUserId: string
}

/**
 * PassAuth session cookies are high-entropy bearer tokens. Stoka never stores
 * or exposes that token: only this one-way fingerprint is persisted so a
 * restore can invalidate the exact browser session that initiated it.
 */
export function fingerprintPlatformSessionToken(sessionToken: string): string {
  if (!sessionToken) {
    throw new HttpError(401, '请先登录 PassAuth')
  }

  return crypto.createHash('sha256').update(sessionToken, 'utf8').digest('hex')
}

export async function assertPlatformSessionCanMutate(
  pool: Queryable,
  sessionFingerprint: string,
): Promise<void> {
  let blocked = false
  try {
    const result = await pool.query(
      `select 1
       from platform_session_reauth_blocks
       where session_fingerprint = $1
       limit 1`,
      [sessionFingerprint],
    )
    blocked = result.rows.length > 0
  } catch {
    throw new HttpError(503, '恢复后重新认证状态校验失败，请稍后重试')
  }

  if (blocked) {
    throw new HttpError(423, RESTORE_REAUTH_ERROR_MESSAGE, {
      code: RESTORE_REAUTH_ERROR_CODE,
      reauthRequired: true,
    })
  }
}

export async function blockPlatformSessionAfterRestore(
  pool: Queryable,
  block: RestoreSessionReauthBlock,
): Promise<void> {
  await pool.query(
    `insert into platform_session_reauth_blocks
      (session_fingerprint, platform_account_id, stoka_user_id, restore_job_id)
     values ($1, $2, $3, $4)
     on conflict (session_fingerprint) do nothing`,
    [block.sessionFingerprint, block.accountId, block.stokaUserId, block.restoreJobId],
  )
}
