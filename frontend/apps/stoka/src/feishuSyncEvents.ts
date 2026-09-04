import { isFeishuBitablePublicStatus, type FeishuBitablePublicStatus } from './feishuBitable'

// Stoka-only, in-memory notifications: never persist connector data across users.
const SYNC_STATUS_EVENT = 'stoka:feishu-sync-status'

export function publishFeishuSyncStatus(status: unknown, ownerId: string): void {
  if (!isFeishuBitablePublicStatus(status)) throw new Error('同步后未返回真实接入状态')
  window.dispatchEvent(new CustomEvent(SYNC_STATUS_EVENT, { detail: { status, ownerId } }))
}

export function subscribeFeishuSyncStatus(ownerId: string, listener: (status: FeishuBitablePublicStatus) => void): () => void {
  const handle = (event: Event) => {
    const detail = (event as CustomEvent<{ status?: unknown; ownerId?: string }>).detail
    if (detail?.ownerId === ownerId && isFeishuBitablePublicStatus(detail.status)) listener(detail.status)
  }
  window.addEventListener(SYNC_STATUS_EVENT, handle)
  return () => window.removeEventListener(SYNC_STATUS_EVENT, handle)
}
