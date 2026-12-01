import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { useEffect, useState } from 'react'
import { apiUrl, notifyDataChanged, refreshPassAuthSession } from '../api/client'

// One authenticated connection per workspace; no polling of business data.
export function useStokaDataEvents(ownerId: string, enabled: boolean) {
  const [readyOwner, setReadyOwner] = useState<string | null>(null)
  useEffect(() => {
    setReadyOwner(null)
    if (!enabled || isReadOnlyPreviewActive() || typeof EventSource === 'undefined') return
    const source = new EventSource(apiUrl('/api/data-events'), { withCredentials: true })
    let revision: string | undefined
    let readWithoutConnection = false
    const receive = (event: MessageEvent, ready = false) => {
      let value: { revision?: unknown; reason?: unknown }
      try { value = JSON.parse(String(event.data)) } catch { return }
      if (typeof value.revision !== 'string' || !['plan-amplification', 'feishu-sync', 'shipment-delay', 'inventory-matrix', 'customer-plan-matrix'].includes(String(value.reason))) return
      // Initial business reads wait for ready. Reconnection catches changes
      // missed while transport was unavailable, including an initial failure.
      if ((!ready || revision !== undefined || readWithoutConnection) && revision !== value.revision) {
        notifyDataChanged(value.revision, ready ? 'feishu-sync' : value.reason as 'plan-amplification' | 'feishu-sync' | 'shipment-delay' | 'inventory-matrix' | 'customer-plan-matrix')
      }
      revision = value.revision
      readWithoutConnection = false
      setReadyOwner(ownerId)
    }
    source.addEventListener('ready', (event) => receive(event as MessageEvent, true))
    source.addEventListener('change', (event) => receive(event as MessageEvent))
    source.onerror = () => { readWithoutConnection = true; setReadyOwner(ownerId); void refreshPassAuthSession() }
    return () => source.close()
  }, [enabled, ownerId])
  return isReadOnlyPreviewActive() || typeof EventSource === 'undefined' || (enabled && readyOwner === ownerId)
}
