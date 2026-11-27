import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { clearAllSwrCaches, createSessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import { ApiError, richerApi, RICHER_SESSION_EXPIRED_EVENT, type Bootstrap } from './api'

const richerBootstrapCache = createSessionSwrCache<Bootstrap>({
  key: 'richer.bootstrap.v1',
  ttlMs: 15 * 60 * 1000,
  maxBytes: 2_500_000,
})

export function clearRicherBootstrapCache() {
  richerBootstrapCache.clear()
}

/** Owns only workspace reads. Mutations keep their independent lifecycle. */
export function useBootstrapRefresh() {
  const [initialCachedBoot] = useState<Bootstrap | null>(() => richerBootstrapCache.read())
  const [boot, setBootState] = useState<Bootstrap | null>(initialCachedBoot)
  const [loading, setLoading] = useState(() => !initialCachedBoot)
  const [failure, setFailure] = useState<unknown>(null)
  const active = useRef<AbortController | null>(null)
  const authenticated = useRef(false)
  const cancel = useCallback(() => { active.current?.abort(); active.current = null }, [])

  const setBoot = useCallback((updater: Bootstrap | null | ((current: Bootstrap | null) => Bootstrap | null)) => {
    setBootState((current) => {
      const next = typeof updater === 'function' ? updater(current) : updater
      if (next) {
        richerBootstrapCache.write(next, next.actor.authUserId)
      }
      return next
    })
  }, [])

  useEffect(() => {
    const expire = () => {
      cancel()
      clearRicherBootstrapCache()
      clearAllSwrCaches()
      if (!authenticated.current) setFailure(new ApiError('登录状态已失效', 401))
      setLoading(false)
    }
    window.addEventListener(RICHER_SESSION_EXPIRED_EVENT, expire)
    return () => { window.removeEventListener(RICHER_SESSION_EXPIRED_EVENT, expire); cancel() }
  }, [cancel])
  const refresh = useCallback(async (options: { quiet?: boolean; customerTitles?: boolean } = {}) => {
    cancel()
    const controller = new AbortController()
    active.current = controller
    const quiet = Boolean(options.quiet)
    if (!quiet) { setLoading(true); setFailure(null) }
    try {
      const next = await richerApi.bootstrap(controller.signal)
      if (options.customerTitles && next.capabilities.manageMasterData) next.customerTitles = await richerApi.customerTitleReferences(controller.signal)
      controller.signal.throwIfAborted()
      authenticated.current = true
      setBoot(next)
      return next
    } catch (error) {
      if (active.current === controller && !controller.signal.aborted) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          clearRicherBootstrapCache()
          clearAllSwrCaches()
          authenticated.current = false
          setBootState(null)
          setFailure(error)
        } else if (!quiet) {
          setFailure(error)
        }
      }
      throw error
    } finally {
      if (active.current === controller) { active.current = null; setLoading(false) }
    }
  }, [cancel, setBoot])
  const refreshCommon = useEffectEvent(async (signal: AbortSignal) => {
    if (!authenticated.current || active.current) return
    try {
      const [products, parties, ownEntities, customerGroups, categories] = await Promise.all([
        richerApi.products(signal), richerApi.parties(signal), richerApi.ownEntities(signal), richerApi.customerGroups(signal), richerApi.categories(signal),
      ])
      if (signal.aborted) return
      setBoot(previous => previous ? { ...previous, products, parties, ownEntities, customerGroups, categories } : previous)
    } catch {
      // Background refresh is best-effort; keep current workspace data without showing a jumping error banner.
    }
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
  return { boot, setBoot, loading, failure, commonDataError: '', refresh }
}
