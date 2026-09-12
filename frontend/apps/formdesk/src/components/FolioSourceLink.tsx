import { ExternalLink } from 'lucide-react'
import { TextActionLink } from '@trada/ui/controls'
import { useFolioSource, type FolioSourceStatus } from './useFolioSource'

export function FolioSourceLink({ table, sourceId, kind, label = '共同资料', status: suppliedStatus }: { table: string; sourceId: string; kind?: string; label?: string; status?: FolioSourceStatus }) {
  const resolvedStatus = useFolioSource(table, suppliedStatus === undefined ? sourceId : '', kind)
  const status = suppliedStatus ?? resolvedStatus.status
  if (status === 'forbidden') return <span role="status">共同资料需开通 Folio 权限</span>
  if (status === 'error') return <span role="status">共同资料暂不可用，请稍后重试</span>
  if (status !== 'mapped') return null
  const search = new URLSearchParams({ sourceApp: 'formdesk', sourceTable: table, sourceId })
  if (kind) search.set('sourceKind', kind)
  const origin = import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || 'http://127.0.0.1:5173') : window.location.origin
  return <TextActionLink href={`${origin}/trada/folio/?${search}`} target="_blank" rel="noopener noreferrer" icon={<ExternalLink size={13} aria-hidden="true" />}>{label}</TextActionLink>
}
