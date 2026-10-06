import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, richerApi, RICHER_SESSION_EXPIRED_EVENT, type Bootstrap } from './api'

/** Owns only workspace reads. Mutations keep their independent lifecycle. */
export function useBootstrapRefresh() {
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<unknown>(null)
  const active = useRef<AbortController | null>(null)
  const authenticated = useRef(false)
  const cancel = useCallback(() => { active.current?.abort(); active.current = null }, [])
  useEffect(() => {
    const expire = () => { cancel(); if (!authenticated.current) setFailure(new ApiError('登录状态已失效', 401)); setLoading(false) }
    window.addEventListener(RICHER_SESSION_EXPIRED_EVENT, expire)
    return () => { window.removeEventListener(RICHER_SESSION_EXPIRED_EVENT, expire); cancel() }
  }, [cancel])
  const refresh = useCallback(async (options: { quiet?: boolean; customerTitles?: boolean } = {}) => {
    cancel()
    const controller = new AbortController()
    active.current = controller
    if (!options.quiet) { setLoading(true); setFailure(null) }
    try {
      const next = await richerApi.bootstrap(controller.signal)
      if (options.customerTitles && next.capabilities.manageMasterData) next.customerTitles = await richerApi.customerTitleReferences(controller.signal)
      controller.signal.throwIfAborted()
      authenticated.current = true
      setBoot(next)
      return next
    } catch (error) {
      if (active.current === controller && !controller.signal.aborted && !options.quiet) setFailure(error)
      throw error
    } finally {
      if (active.current === controller) { active.current = null; setLoading(false) }
    }
  }, [cancel])
  return { boot, setBoot, loading, failure, refresh }
}
