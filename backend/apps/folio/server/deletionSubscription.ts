import type { FeishuClient } from './feishuClient.js'

/** Only subscribes the Base explicitly configured for Folio. */
export function createDeletionSubscription(client: Pick<FeishuClient, 'getDeletionEventSubscriptionStatus' | 'subscribeDeletionEvents'> | null, enabled: boolean) {
  let state = { subscribed: false, checkedAt: null as string | null, error: null as string | null }
  let running: Promise<void> | null = null
  return {
    status: () => ({ ...state }),
    check() {
      if (!enabled || !client) return Promise.resolve()
      if (!running) running = (async () => {
        try {
          let receipt = await client.getDeletionEventSubscriptionStatus()
          if (!receipt.subscribed) { await client.subscribeDeletionEvents(); receipt = await client.getDeletionEventSubscriptionStatus() }
          state = { subscribed: receipt.subscribed, checkedAt: new Date().toISOString(), error: receipt.subscribed ? null : '飞书删除事件订阅尚未生效' }
        } catch { state = { subscribed: false, checkedAt: new Date().toISOString(), error: '飞书删除事件订阅未能确认，请核对应用权限与发布状态' } }
      })().finally(() => { running = null })
      return running
    },
  }
}
