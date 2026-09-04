import { useCallback, useEffect, useRef, useState } from 'react'
import { requestErrorMessage, requestJson } from '../../api/client'

// Each result belongs to its exact query. A slow earlier scenario cannot replace
// a newer one, and previous percentages never label a stale matrix as current.
export function useInspectionData<T>(url: string, initialValue: T) {
  const active = useRef<AbortController | null>(null)
  const [result, setResult] = useState<{ url: string; data: T; error: string; loading: boolean; at: Date | null } | null>(null)
  const reload = useCallback(async () => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setResult((previous) => ({ url, data: previous?.url === url ? previous.data : initialValue, error: '', loading: true, at: previous?.url === url ? previous.at : null }))
    try {
      const data = await requestJson<T>(url, { signal: controller.signal })
      if (!controller.signal.aborted) setResult({ url, data, error: '', loading: false, at: new Date() })
      return data
    } catch (error) {
      if (!controller.signal.aborted) setResult({ url, data: initialValue, error: requestErrorMessage(error, '库存试算加载失败'), loading: false, at: null })
      throw error
    }
  }, [url, initialValue])
  useEffect(() => {
    void reload().catch(() => undefined)
    return () => active.current?.abort()
  }, [reload])
  const current = result?.url === url ? result : null
  return { data: current?.data ?? initialValue, loading: current?.loading ?? true, error: current?.error ?? '', lastSyncedAt: current?.at ?? null, reload }
}
