import { useEffect } from 'react'
import { useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { FOLIO_SESSION_EXPIRED_EVENT } from '../../../../integrations/folioCatalog'
import { checkPassAuthSession } from '../../../../integrations/passAuthSession'
import { SESSION_EXPIRED_EVENT, refreshPassAuthSession, requestJson } from '../api/client'

/**
 * 会话守卫：
 * - 用户在页面上有真实操作（点击、键盘、滚动、触摸）时，定期向服务端发心跳，
 *   让共享登录会话按"最近操作时间"滑动续期；无操作则不续期，服务端按空闲超时自动过期。
 * - 任何请求返回 401（client.ts 派发 SESSION_EXPIRED_EVENT，或共享 folioCatalog 派发 FOLIO_SESSION_EXPIRED_EVENT）即标记会话过期。
 */
export function useSessionGuard(enabled = true) {
  useEffect(() => {
    if (!enabled) return
    const forwardFolioSessionExpired = () => {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }
    window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
    return () => window.removeEventListener(FOLIO_SESSION_EXPIRED_EVENT, forwardFolioSessionExpired)
  }, [enabled])

  return useIdleSessionGuard({
    checkSession: checkPassAuthSession,
    enabled,
    keepAlive: (signal) => requestJson('/api/me', { signal }),
    passAuthKeepAlive: refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })
}
