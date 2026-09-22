import { useEffect, useState } from 'react'
import { requestErrorStatus } from '../api/client'
import { readFolioSource } from './folioSessionApi'

export type FolioSourceStatus = 'idle' | 'loading' | 'mapped' | 'unknown' | 'forbidden' | 'error'
export type FolioSourceResolution = { status: FolioSourceStatus; managedFields: readonly string[] }

export function useFolioSource(table: string, sourceId: string, sourceKind?: string): FolioSourceResolution {
  const key = `${table}:${sourceId}:${sourceKind ?? ""}`
  const [result, setResult] = useState<{ key: string } & FolioSourceResolution>(() => ({ key, status: sourceId ? 'loading' : 'idle', managedFields: [] }))
  useEffect(() => {
    if (!sourceId) return
    const controller = new AbortController()
    void readFolioSource(table, sourceId, sourceKind, controller.signal)
      .then((source) => {
        if (controller.signal.aborted) return
        const valid = source.record && typeof source.record.id === 'string' && source.record.id.trim() &&
          Array.isArray(source.managedFields) && source.managedFields.every((field) => typeof field === 'string')
        setResult({ key, status: valid ? 'mapped' : 'error', managedFields: valid ? source.managedFields : [] })
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        const status = requestErrorStatus(cause)
        setResult({ key, status: status === 404 ? 'unknown' : status === 403 ? 'forbidden' : 'error', managedFields: [] })
      })
    return () => controller.abort()
  }, [key, sourceId, sourceKind, table])
  return sourceId ? result.key === key ? result : { status: 'loading', managedFields: [] } : { status: 'idle', managedFields: [] }
}
