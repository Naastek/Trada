import { useEffect, useRef } from 'react'
import { STOKA_DATA_CHANGED_EVENT, type StokaDataChangedEventDetail } from '../api/client'

// Event-driven invalidation only. Page entry/query changes own their first read.
export function useAutoDataSync(
  reload: (change?: StokaDataChangedEventDetail) => Promise<unknown>,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const reloadRef = useRef(reload)
  const enabledRef = useRef(enabled)
  const drainRef = useRef<(() => void) | null>(null)
  useEffect(() => { reloadRef.current = reload }, [reload])
  useEffect(() => { enabledRef.current = enabled; drainRef.current?.() }, [enabled])
  useEffect(() => {
    let disposed = false
    let inFlight = false
    let pending: StokaDataChangedEventDetail | undefined
    let dirty = false
    async function drain() {
      if (disposed || !enabledRef.current || inFlight || !dirty) return
      inFlight = true
      dirty = false
      const change = pending
      pending = undefined
      try { await reloadRef.current(change) } catch { /* Readers own their visible error/retry state. */ }
      finally { inFlight = false; if (!disposed && dirty) void drain() }
    }
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<StokaDataChangedEventDetail>).detail
      // A source sync needs a full refresh even if a plan event follows it.
      if (pending?.reason !== 'feishu-sync' && pending?.reason !== 'shipment-delay' && pending?.reason !== 'inventory-matrix') pending = detail
      dirty = true
      void drain()
    }
    drainRef.current = () => { void drain() }
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, changed)
    return () => { disposed = true; drainRef.current = null; window.removeEventListener(STOKA_DATA_CHANGED_EVENT, changed) }
  }, [])
}
