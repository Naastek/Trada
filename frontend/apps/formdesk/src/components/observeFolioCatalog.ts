import { requestJson } from '../api/client'
import { parseFolioCatalog, type FolioCatalogPayload, type FolioViewResource } from './folioCatalog'

/** Page-owned refresh: no persisted business data, overlapping reads or hidden-tab polling. */
export function observeFolioCatalog(
  resource: FolioViewResource,
  onValue: (value: FolioCatalogPayload) => void,
  onError: (error: unknown) => void,
  path = `/api/folio-catalog?resource=${resource}`,
) {
  let stopped = false
  let pending = false
  let failed = false
  const controller = new AbortController()
  async function refresh() {
    if (stopped || pending || document.visibilityState === 'hidden') return
    pending = true
    try {
      const value = await requestJson<unknown>(path, { signal: controller.signal, cache: 'no-store' })
      if (!stopped) {
        failed = false
        onValue(parseFolioCatalog(value))
      }
    } catch (error) {
      if (!stopped && !failed) {
        failed = true
        onError(error)
      }
    } finally {
      pending = false
    }
  }
  void refresh()
  const timer = window.setInterval(() => {
    void refresh()
  }, 5000)
  const resume = () => {
    void refresh()
  }
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', resume)
  return () => {
    stopped = true
    controller.abort()
    window.clearInterval(timer)
    window.removeEventListener('focus', resume)
    document.removeEventListener('visibilitychange', resume)
  }
}
