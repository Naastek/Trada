// Only invalidate the current user's settings; connector data stays in the API.
const INVENTORY_CHANGED_EVENT = 'stoka:feishu-inventory-changed'

export function publishFeishuInventoryChanged(ownerId: string): void {
  window.dispatchEvent(new CustomEvent(INVENTORY_CHANGED_EVENT, { detail: { ownerId } }))
}

export function subscribeFeishuInventoryChanged(ownerId: string, listener: () => void): () => void {
  const handle = (event: Event) => {
    if ((event as CustomEvent<{ ownerId?: string }>).detail?.ownerId === ownerId) listener()
  }
  window.addEventListener(INVENTORY_CHANGED_EVENT, handle)
  return () => window.removeEventListener(INVENTORY_CHANGED_EVENT, handle)
}
