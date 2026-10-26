export const FEISHU_IDENTITY_CHANGED_EVENT = 'trada:feishu-identity-changed'
export const FEISHU_IDENTITY_INVALIDATION_KEY = 'trada:feishu-identity-invalidation'

/** Other tabs receive only an invalidation nonce and must read their own authorized API. */
export function notifyFeishuIdentityChanged(detail: { tenantKey: string; module?: 'seal' | 'expenses' }) {
  window.dispatchEvent(new CustomEvent(FEISHU_IDENTITY_CHANGED_EVENT, { detail }))
  try { window.localStorage.setItem(FEISHU_IDENTITY_INVALIDATION_KEY, crypto.randomUUID()) } catch { /* Focus refresh also covers unavailable storage. */ }
}
