import { useEffect, useRef } from 'react'
import type { BootstrapPayload } from '../shared/types'
import { fetchBootstrapStatusWithCache, requestErrorMessage, requestErrorStatus } from './api/client'
import { dispatchFormDeskToast } from './components/toastEvents'

/** Refresh available data and permissions, leaving all draft/editor state with its owner. */
export function useLiveBootstrap(bootstrap: BootstrapPayload | null, onValue: (value: BootstrapPayload) => void, enabled: boolean) {
  const latest = useRef({ bootstrap, onValue })
  useEffect(() => { latest.current = { bootstrap, onValue } }, [bootstrap, onValue])
  const userId = bootstrap?.currentUser.id
  useEffect(() => {
    if (!enabled || !userId) return
    let stopped = false, pending = false, failed = false
    async function refresh() {
      if (stopped || pending || document.visibilityState === 'hidden') return
      pending = true
      const snapshot = latest.current.bootstrap
      try {
        const { payload: value, notModified } = await fetchBootstrapStatusWithCache()
        // Skip expensive serialization and re-renders when ETag matched (HTTP 304).
        if (!stopped && !notModified && latest.current.bootstrap === snapshot && value.currentUser.id === userId && JSON.stringify(value) !== JSON.stringify(snapshot)) {
          latest.current.onValue(value)
        }
        failed = false
      } catch (error) {
        if (!stopped && !failed && requestErrorStatus(error) !== 401) dispatchFormDeskToast(requestErrorMessage(error, '资料刷新失败，稍后将自动重试。'), 'error')
        failed = true
      } finally { pending = false }
    }
    const resume = () => { void refresh() }
    const timer = window.setInterval(resume, 15000)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => { stopped = true; window.clearInterval(timer); window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume) }
  }, [enabled, userId])
}
