import { useFolioSource, type FolioSourceStatus } from './useFolioSource'
import { FolioMark } from './FolioMark'
import { folioCreateKind, folioWorkspaceHref, type FolioViewResource } from './folioCatalog'

const tableResource: Record<string, FolioViewResource> = {
  customers: 'customers',
  service_companies: 'serviceCompanies',
  upstream_companies: 'upstreamCompanies',
  products: 'products',
  warehouses: 'warehouses',
}

export function FolioSourceLink({
  table,
  sourceId,
  kind,
  status: suppliedStatus,
}: {
  table: string
  sourceId: string
  kind?: string
  status?: FolioSourceStatus
}) {
  const resolvedStatus = useFolioSource(table, suppliedStatus === undefined ? sourceId : '', kind)
  const status = suppliedStatus ?? resolvedStatus.status
  if (status === 'forbidden') return <span role="status">共同资料需开通 Folio 权限</span>
  if (status === 'error') return <span role="status">共同资料暂不可用，请稍后重试</span>

  const search = new URLSearchParams()
  if (status === 'mapped') {
    search.set('sourceApp', 'formdesk')
    search.set('sourceTable', table)
    search.set('sourceId', sourceId)
    if (kind) search.set('sourceKind', kind)
  } else {
    const resource = tableResource[table]
    search.set('view', kind ?? (resource ? folioCreateKind[resource] : 'groups'))
  }

  return (
    <a
      aria-label="在 Folio 打开"
      className="folio-source-mark"
      href={folioWorkspaceHref(search)}
      rel="noopener noreferrer"
      target="_blank"
    >
      <FolioMark />
      <span className="sr-only">在 Folio 打开</span>
    </a>
  )
}
