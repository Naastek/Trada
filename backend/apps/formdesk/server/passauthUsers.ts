import type { AssignableUserAccount } from '../shared/types.js'
import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'
import { HttpError } from './httpError.js'

interface PassAuthAccountPayload {
  id?: unknown
  username?: unknown
  displayName?: unknown
}

export async function fetchPassAuthFormDeskUsers(input: {
  internalToken: string
  platformAuthVerifyUrl: string
  fetchImpl?: typeof fetch
}): Promise<AssignableUserAccount[]> {
  const endpoint = new URL('/internal/passauth/module-users/formdesk', input.platformAuthVerifyUrl)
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
    throw new HttpError(503, '暂时无法同步 PassAuth 用户列表')
  }

  if (!response.ok) {
    throw new HttpError(503, 'PassAuth 用户列表同步失败')
  }

  const body = await response.json().catch(() => null) as { accounts?: PassAuthAccountPayload[] } | null
  if (!Array.isArray(body?.accounts)) {
    throw new HttpError(503, 'PassAuth 用户列表响应格式不正确')
  }

  return body.accounts.map((account) => {
    if (typeof account.id !== 'string' || typeof account.username !== 'string' || typeof account.displayName !== 'string') {
      throw new HttpError(503, 'PassAuth 用户列表响应格式不正确')
    }
    return {
      authUserId: account.id,
      username: account.username,
      name: account.displayName.trim() || account.username,
    }
  })
}
