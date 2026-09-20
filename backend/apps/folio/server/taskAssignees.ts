import { INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'

import { HttpError } from './httpError.js'

export interface TaskAssignee { id: string; displayName: string; isPlatformAdmin?: boolean }

/** Reads the minimal, already-authorized PassAuth account directory. */
export function createTaskAssigneeDirectory(input: { platformBaseUrl: string; internalToken: string | undefined; fetcher?: typeof fetch }) {
  const token = input.internalToken?.trim()
  const endpoint = new URL('/internal/passauth/module-users/folio?includePlatformAdmins=true', input.platformBaseUrl).toString()
  const fetcher = input.fetcher ?? fetch
  return async (): Promise<TaskAssignee[]> => {
    if (!token) throw new HttpError(503, '处理人目录尚未配置')
    let response: Response
    try { response = await fetcher(endpoint, { headers: { [INTERNAL_PLATFORM_TOKEN_HEADER]: token }, signal: AbortSignal.timeout(10_000), redirect: 'error' }) }
    catch { throw new HttpError(503, '处理人目录暂时不可用') }
    if (!response.ok) throw new HttpError(503, '处理人目录暂时不可用')
    const body = await response.json().catch(() => null) as unknown
    if (!body || typeof body !== 'object' || !Array.isArray((body as { accounts?: unknown }).accounts)) throw new HttpError(503, '处理人目录响应无效')
    const accounts = (body as { accounts: unknown[] }).accounts.flatMap((item): TaskAssignee[] => {
      if (!item || typeof item !== 'object') return []
      const account = item as { id?: unknown; displayName?: unknown; isPlatformAdmin?: unknown }
      return typeof account.id === 'string' && typeof account.displayName === 'string' && account.id.trim() && account.displayName.trim() ? [{ id: account.id, displayName: account.displayName, ...(account.isPlatformAdmin === true ? { isPlatformAdmin: true } : {}) }] : []
    })
    return accounts.sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-CN') || left.id.localeCompare(right.id))
  }
}
