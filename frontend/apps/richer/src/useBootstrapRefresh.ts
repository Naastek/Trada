import { errorMessage } from './errorMessage'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { ApiError, richerApi, RICHER_SESSION_EXPIRED_EVENT, type Bootstrap } from './api'

/** Owns only workspace reads. Mutations keep their independent lifecycle. */
export function useBootstrapRefresh() {
  const [boot, setBoot] = useState<Bootstrap | null>(null)
  const [loading, setLoading] = useState(true)
  const [commonDataError, setCommonDataError] = useState('')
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
  const refreshCommon = useEffectEvent(async (signal: AbortSignal) => {
    if (!authenticated.current || active.current) return
    try {
      const [products, parties, ownEntities, customerGroups, categories] = await Promise.all([
        richerApi.products(signal), richerApi.parties(signal), richerApi.ownEntities(signal), richerApi.customerGroups(signal), richerApi.categories(signal),
      ])
      if (signal.aborted) return
      setBoot(previous => previous ? { ...previous, products, parties, ownEntities, customerGroups, categories } : previous)
      setCommonDataError('')
    } catch (error) { if (!signal.aborted) setCommonDataError(errorMessage(error, '共同资料刷新失败')) }
  })
  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    const run = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try { await refreshCommon(controller.signal) } finally { inFlight = false }
    }
    const timer = window.setInterval(() => { void run() }, 30000)
    window.addEventListener('focus', run)
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', run) }
  }, [])
  return { boot, setBoot, loading, failure, commonDataError, refresh }
}
