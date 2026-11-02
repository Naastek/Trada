import { useEffect, useState } from 'react'
import { TextAction, TextActionLink } from '@trada/ui/controls'
import { RICHER_SESSION_EXPIRED_EVENT } from './api'

type Result = { key: string; status: 'loading' | 'mapped' | 'unknown' | 'forbidden' | 'error'; code?: string | null }
export function FolioNumber({ table, sourceId, kind, onAssociate }: { table: string; sourceId: string; kind?: string; onAssociate?: () => void }) {
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const refreshNumber = () => setRefresh(value => value + 1)
    window.addEventListener('focus', refreshNumber)
    window.addEventListener('folio-source-binding-changed', refreshNumber)
    return () => {
      window.removeEventListener('focus', refreshNumber)
      window.removeEventListener('folio-source-binding-changed', refreshNumber)
    }
  }, [])
  const key = `${table}:${sourceId}:${kind ?? ''}:${refresh}`
  const [result, setResult] = useState<Result>({ key, status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    const search = new URLSearchParams({ app: 'richer', table, id: sourceId }); if (kind) search.set('kind', kind)
    void fetch(`/trada/folio/api/source?${search}`, { credentials: 'include', signal: controller.signal }).then(async response => {
      if (response.status === 401) window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT))
      let next: Result = { key, status: response.status === 404 ? 'unknown' : response.status === 403 ? 'forbidden' : 'error' }
      if (response.ok) {
        const body = await response.json(); const record = body?.record
        if (record && typeof record.id === 'string' && record.id.trim() && (record.code == null || typeof record.code === 'string')) next = { key, status: 'mapped', code: typeof record.code === 'string' ? record.code.trim() : null }
      }
      if (!controller.signal.aborted) setResult(next)
    }).catch(() => { if (!controller.signal.aborted) setResult({ key, status: 'error' }) })
    return () => controller.abort()
  }, [key, table, sourceId, kind])
  const current = result.key === key ? result : { status: 'loading' }
  if (current.status === 'loading') return <span>读取中…</span>
  if (current.status === 'forbidden') return <span>需开通 Folio 权限</span>
  if (current.status === 'error') return <TextAction onClick={() => setRefresh(value => value + 1)}>编号读取失败，重试</TextAction>
  if (current.status === 'unknown') return <span>未关联 Folio{onAssociate ? <> <TextAction onClick={onAssociate}>关联 Folio</TextAction></> : null}</span>
  const search = new URLSearchParams({ sourceApp: 'richer', sourceTable: table, sourceId }); if (kind) search.set('sourceKind', kind)
  const origin = import.meta.env.DEV ? import.meta.env.VITE_FOLIO_WEB_ORIGIN || 'http://127.0.0.1:5182' : window.location.origin
  return <span><TextActionLink href={`${origin}/trada/folio/?${search}`} target="_blank" rel="noopener noreferrer">{'code' in current && current.code || '待补号'}</TextActionLink>{onAssociate ? <> <TextAction onClick={onAssociate}>核对关联</TextAction></> : null}</span>
}
