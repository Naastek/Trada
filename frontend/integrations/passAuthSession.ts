import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

const sessionPath = `${TRADA_API_BASE_PATHS.passauth}/auth/session`

export async function checkPassAuthSession(renew: boolean, signal: AbortSignal): Promise<{ trusted: boolean } | null> {
  const response = await fetch(sessionPath, {
    method: renew ? 'POST' : 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  })
  if (response.status === 401) return null
  if (!response.ok) throw new Error('无法核验 PassAuth 会话')
  const result = await response.json()
  if (typeof result?.trusted !== 'boolean') throw new Error('PassAuth 会话状态无效')
  return { trusted: result.trusted }
}
