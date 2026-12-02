import { useCallback, useEffect, useRef, useState } from 'react'
import { requestErrorMessage, requestErrorStatus, requestJson } from '../../api/client'
import {
  readActiveStokaAuthUserId,
  readCachedStokaEndpoint,
  writeCachedStokaEndpoint,
} from '../../sessionDataCache'

// Each result belongs to its exact query. A slow earlier scenario cannot replace
// a newer one, and previous percentages never label a stale matrix as current.
export function useInspectionData<T>(url: string, initialValue: T) {
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<{ url: string; data: T; error: string; loading: boolean; at: Date | null } | null>(() => {
    const cached = readCachedStokaEndpoint<T>(readActiveStokaAuthUserId(), url)
    return cached ? { url, data: cached.data, error: '', loading: false, at: new Date(cached.savedAt) } : null
  })
  const reload = useCallback(async () => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const authUserId = readActiveStokaAuthUserId()
    const cached = readCachedStokaEndpoint<T>(authUserId, url)
    setResult((previous) => {
      if (previous?.url === url) {
        return { url, data: previous.data, error: '', loading: true, at: previous.at }
      }
      if (cached) {
        return { url, data: cached.data, error: '', loading: true, at: new Date(cached.savedAt) }
      }
      return { url, data: initialValue, error: '', loading: true, at: null }
    })
    try {
      const data = await requestJson<T>(url, { signal: controller.signal })
      if (!controller.signal.aborted) {
        writeCachedStokaEndpoint(readActiveStokaAuthUserId(), url, data)
        setResult((previous) => ({ url, data: previous?.url === url && JSON.stringify(previous.data) === JSON.stringify(data) ? previous.data : data, error: '', loading: false, at: new Date() }))
      }
      return data
    } catch (error) {
      const status = requestErrorStatus(error)
      const retain = status === null || status >= 500
      if (controller.signal.aborted) throw error
      setResult((previous) => ({ url, data: retain && previous?.url === url ? previous.data : initialValue, error: requestErrorMessage(error, '库存试算加载失败'), loading: false, at: retain && previous?.url === url ? previous.at : null }))
      throw error
    }
  }, [url, initialValue])
  useEffect(() => {
    void reload().catch(() => undefined)
    return () => active.current?.abort()
  }, [reload])
  const current = result?.url === url
    ? result
    : (() => {
        const cached = readCachedStokaEndpoint<T>(readActiveStokaAuthUserId(), url)
        return cached ? { url, data: cached.data, error: '', loading: false, at: new Date(cached.savedAt) } : null
      })()
  return { data: current?.data ?? initialValue, loading: (current?.loading ?? true) && !current?.at, refreshing: Boolean(current?.loading && current.at), error: current?.error ?? '', lastSyncedAt: current?.at ?? null, reload }
}
