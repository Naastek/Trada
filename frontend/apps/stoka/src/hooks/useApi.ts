import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'
import { requestErrorMessage, requestErrorStatus, requestJson } from '../api/client'

export function useApi<T>(url: string | null, initialValue: T) {
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<{ url: string | null; data: T; pending: boolean; error: string; at: Date | null } | null>(null)
  const reload = useCallback(async () => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    if (!url) {
      setResult({ url, data: initialValue, pending: false, error: '', at: null })
      return initialValue
    }
    setResult((previous) => ({ url, data: previous?.url === url ? previous.data : initialValue, pending: true, error: '', at: previous?.url === url ? previous.at : null }))
    try {
      const data = await requestJson<T>(url, { signal: controller.signal })
      if (!controller.signal.aborted) setResult((previous) => ({ url, data: previous?.url === url && JSON.stringify(previous.data) === JSON.stringify(data) ? previous.data : data, pending: false, error: '', at: new Date() }))
      return data
    } catch (error) {
      const status = requestErrorStatus(error)
      const retain = status === null || status >= 500
      if (!controller.signal.aborted) setResult((previous) => ({ url, data: retain && previous?.url === url ? previous.data : initialValue, pending: false, error: requestErrorMessage(error, '请求失败'), at: retain && previous?.url === url ? previous.at : null }))
      throw error
    }
  }, [initialValue, url])
  useEffect(() => {
    void reload().catch(() => undefined)
    return () => active.current?.abort()
  }, [reload])
  const current = result?.url === url ? result : null
  const setData = useCallback((next: SetStateAction<T>) => setResult((previous) => {
    const data = previous?.url === url ? previous.data : initialValue
    return { url, data: typeof next === 'function' ? (next as (value: T) => T)(data) : next, pending: previous?.pending ?? false, error: previous?.error ?? '', at: previous?.at ?? null }
  }), [url, initialValue])
  return { data: current?.data ?? initialValue, setData, loading: Boolean(url) && (current?.pending ?? true) && !current?.at, refreshing: Boolean(current?.pending && current.at), error: current?.error ?? '', reload, lastSyncedAt: current?.at ?? null }
}
