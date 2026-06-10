import { useEffect, useState } from 'react'
import { SESSION_EXPIRED_EVENT, requestJson } from '../api/client'

const KEEPALIVE_INTERVAL_MS = 5 * 60 * 1000

const ACTIVITY_EVENTS: Array<keyof WindowEventMap> = ['pointerdown', 'keydown', 'wheel', 'touchstart']

/**
 * 会话守卫：
 * - 用户在页面上有真实操作（点击、键盘、滚动、触摸）时，定期向服务端发心跳，
 *   让共享登录会话按"最近操作时间"滑动续期；无操作则不续期，服务端按空闲超时自动过期。
 * - 任何请求返回 401（client.ts 派发 SESSION_EXPIRED_EVENT）即标记会话过期。
 */
export function useSessionGuard() {
  const [sessionExpired, setSessionExpired] = useState(false)

  useEffect(() => {
    function markExpired() {
      setSessionExpired(true)
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, markExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, markExpired)
  }, [])

  useEffect(() => {
    let lastActivityAt = Date.now()
    let lastKeepAliveAt = Date.now()

    function markActivity() {
      lastActivityAt = Date.now()
    }

    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, markActivity, { passive: true })
    }

    const timer = window.setInterval(() => {
      if (lastActivityAt <= lastKeepAliveAt) return
      lastKeepAliveAt = Date.now()
      void requestJson('/api/me').catch(() => undefined)
    }, KEEPALIVE_INTERVAL_MS)

    return () => {
      window.clearInterval(timer)
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, markActivity)
      }
    }
  }, [])

  return sessionExpired
}
