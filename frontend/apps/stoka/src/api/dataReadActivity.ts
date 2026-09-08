// Activity metadata only: no request URLs, response data, credentials, or persistence.
export function createDataReadActivity() {
  const listeners = new Set<() => void>()
  let pending = 0
  let epoch = 0
  let scope = ''
  let account = ''
  let failed = false
  let succeeded = false
  let snapshot = { loading: false, error: '', lastSyncedAt: null as Date | null }
  function publish(at = snapshot.lastSyncedAt) {
    snapshot = { loading: pending > 0, error: failed ? '部分数据读取失败，请查看当前页面提示' : '', lastSyncedAt: at }
    listeners.forEach((listener) => listener())
  }
  return {
    enterScope(nextScope: string, nextAccount: string) {
      if (scope === nextScope && account === nextAccount) return
      const sameAccount = account === nextAccount
      scope = nextScope
      account = nextAccount
      epoch++
      pending = 0
      failed = false
      succeeded = false
      publish(sameAccount ? snapshot.lastSyncedAt : null)
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    getSnapshot: () => snapshot,
    begin() {
      const requestEpoch = epoch
      if (pending === 0) { failed = false; succeeded = false }
      pending++
      publish()
      let done = false
      return (outcome: 'success' | 'failure' | 'aborted') => {
        if (done || epoch !== requestEpoch) return
        done = true
        pending--
        if (outcome === 'success') succeeded = true
        if (outcome === 'failure') failed = true
        publish(pending === 0 && succeeded && !failed ? new Date() : snapshot.lastSyncedAt)
      }
    },
  }
}
export const dataReadActivity = createDataReadActivity()
export function isBusinessDataRead(url: string, method = 'GET') {
  const path = url.split('?')[0]
  if (!path.startsWith('/api/') || /^\/api\/(auth|feishu-bitable)(\/|$)/.test(path)) return false
  return method.toUpperCase() === 'GET' || (method.toUpperCase() === 'POST' && path === '/api/inspection/supply-demand-table/query')
}
