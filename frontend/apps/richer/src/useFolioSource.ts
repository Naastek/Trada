import { useEffect, useState } from 'react'
import { RICHER_SESSION_EXPIRED_EVENT } from './api'

export type FolioSourceStatus = 'idle' | 'loading' | 'mapped' | 'unknown' | 'forbidden' | 'error'
export type FolioSourceResolution = { status: FolioSourceStatus; managedFields: readonly string[] }

export function useFolioSource(table: string, sourceId: string, sourceKind?: string): FolioSourceResolution {
  const key = `${table}:${sourceId}:${sourceKind ?? ""}`
  const [result, setResult] = useState<{ key: string } & FolioSourceResolution>(() => ({ key, status: sourceId ? 'loading' : 'idle', managedFields: [] }))
  useEffect(() => {
    if (!sourceId) return
    const controller = new AbortController()
    const query = new URLSearchParams({ app: 'richer', table, id: sourceId })
    if (sourceKind) query.set('kind', sourceKind)
    void fetch(`/trada/folio/api/source?${query}`, { credentials: 'include', signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return
        if (response.status === 401) window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT))
        let status: FolioSourceStatus = response.status === 404 ? 'unknown' : response.status === 403 ? 'forbidden' : 'error'
        let managedFields: string[] = []
        if (response.ok) {
          const body: unknown = await response.json().catch(() => null)
          const record = body && typeof body === 'object' && 'record' in body ? body.record : null
          const fields = body && typeof body === 'object' && 'managedFields' in body ? body.managedFields : null
          if (record && typeof record === 'object' && 'id' in record && typeof record.id === 'string' && record.id.trim() &&
            Array.isArray(fields) && fields.every((field) => typeof field === 'string')) {
            status = 'mapped'
            managedFields = fields
          }
        }
        if (!controller.signal.aborted) setResult({ key, status, managedFields })
      })
      .catch(() => { if (!controller.signal.aborted) setResult({ key, status: 'error', managedFields: [] }) })
    return () => controller.abort()
  }, [key, sourceId, sourceKind, table])
  return sourceId ? result.key === key ? result : { status: 'loading', managedFields: [] } : { status: 'idle', managedFields: [] }
}
