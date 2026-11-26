import { useEffect } from 'react'
import { FEISHU_EMBED_LEAVE_EVENT, type FeishuEmbedLeaveRequest } from './navigation'

export function useFeishuIntegrationEmbed({ enabled, sessionExpired, sessionExpiredEvent, prepareLeave }: {
  enabled: boolean
  sessionExpired: boolean
  sessionExpiredEvent?: string
  prepareLeave?: () => Promise<boolean>
}) {
  useEffect(() => {
    if (!enabled) return
    const leave = (event: Event) => (event as FeishuEmbedLeaveRequest).detail.respond(prepareLeave?.() ?? Promise.resolve(!document.querySelector('[role="dialog"][aria-modal="true"]')))
    const unload = (event: BeforeUnloadEvent) => { if (document.querySelector('[role="dialog"][aria-modal="true"]')) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener(FEISHU_EMBED_LEAVE_EVENT, leave)
    window.addEventListener('beforeunload', unload)
    return () => { window.removeEventListener(FEISHU_EMBED_LEAVE_EVENT, leave); window.removeEventListener('beforeunload', unload) }
  }, [enabled, prepareLeave])
  useEffect(() => {
    if (!enabled || window.parent === window) return
    const expire = () => window.parent.postMessage({ type: 'trada:feishu-integration-session-expired' }, window.location.origin)
    if (sessionExpired) expire()
    if (sessionExpiredEvent) window.addEventListener(sessionExpiredEvent, expire)
    return () => { if (sessionExpiredEvent) window.removeEventListener(sessionExpiredEvent, expire) }
  }, [enabled, sessionExpired, sessionExpiredEvent])
}
