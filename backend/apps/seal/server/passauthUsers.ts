import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'

import { HttpError } from './httpError.js'

export interface PassAuthSealUser {
  authUserId: string
  displayName: string
  isPlatformAdmin: boolean
}

export async function verifyLegacySealRecipient(input: {
  internalToken: string
  platformAuthVerifyUrl: string
  tenantKey: string
  userId: string
  authUserId: string
  fetchImpl?: typeof fetch
}): Promise<boolean> {
  const endpoint = new URL('/internal/passauth/feishu-identities/seal/legacy-event', input.platformAuthVerifyUrl)
  const response = await (input.fetchImpl ?? fetch)(endpoint, {
    method: 'POST', signal: AbortSignal.timeout(5_000),
    headers: { 'content-type': 'application/json', [INTERNAL_PLATFORM_TOKEN_HEADER]: input.internalToken },
    body: JSON.stringify({tenantKey:input.tenantKey,userId:input.userId,authUserId:input.authUserId}),
  }).catch(() => { throw new HttpError(503, '暂时无法核验飞书申请人的账号状态') })
  if (!response.ok) throw new HttpError(503, '飞书申请人的账号状态核验失败')
  const body = await response.json() as { eligible?: unknown }
  if (typeof body.eligible !== 'boolean') throw new HttpError(503, '飞书申请人的账号状态响应无效')
  return body.eligible
}

interface PassAuthAccountPayload {
  id?: unknown
  username?: unknown
  displayName?: unknown
  isPlatformAdmin?: unknown
}

export async function fetchPassAuthSealUsers(input: {
  internalToken: string
  platformAuthVerifyUrl: string
  fetchImpl?: typeof fetch
}): Promise<PassAuthSealUser[]> {
  const endpoint = new URL('/internal/passauth/module-users/seal', input.platformAuthVerifyUrl)
  endpoint.searchParams.set('includePlatformAdmins', 'true')
  let response: Response

  try {
    response = await (input.fetchImpl ?? fetch)(endpoint, {
      signal: AbortSignal.timeout(5_000),
      headers: {
        accept: 'application/json',
        [INTERNAL_PLATFORM_TOKEN_HEADER]: input.internalToken,
      },
    })
  } catch {
    throw new HttpError(503, '暂时无法同步 PassAuth 的 Seal 用户列表')
  }

  if (!response.ok) {
    throw new HttpError(503, 'PassAuth 的 Seal 用户列表同步失败')
  }

  const body = await response.json().catch(() => null) as { accounts?: PassAuthAccountPayload[] } | null
  if (!Array.isArray(body?.accounts)) {
    throw new HttpError(503, 'PassAuth 的 Seal 用户列表响应格式不正确')
  }

  return body.accounts.map((account) => {
    if (
      typeof account.id !== 'string' ||
      typeof account.username !== 'string' ||
      typeof account.displayName !== 'string' ||
      typeof account.isPlatformAdmin !== 'boolean'
    ) {
      throw new HttpError(503, 'PassAuth 的 Seal 用户列表响应格式不正确')
    }
    return {
      authUserId: account.id,
      displayName: account.displayName.trim() || account.username,
      isPlatformAdmin: account.isPlatformAdmin,
    }
  })
}
