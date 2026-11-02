import { IconButton } from '@trada/ui/controls'
import { useFolioSource, type FolioSourceStatus } from './useFolioSource'
import { FolioMark } from './FolioMark'
import { useMasterDataPreferences } from './masterDataPreferences'
import { folioWorkspaceHref } from './folioCatalog'

function viewForSourceTable(table: string): string {
  if (table === 'customers') return 'entities'
  if (table === 'service_companies' || table === 'upstream_companies') return 'entities'
  if (table === 'warehouses') return 'locations'
  return 'products'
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
  const { readOnly } = useMasterDataPreferences()
  const resolvedStatus = useFolioSource(table, suppliedStatus === undefined && !readOnly ? sourceId : '', kind)
  const status = suppliedStatus ?? resolvedStatus.status
  if (status === 'forbidden') return <span role="status">共同资料需开通 Folio 权限</span>
  if (status === 'error') return <span role="status">共同资料暂不可用，请稍后重试</span>
  if (status === 'idle' && !readOnly) return null

  const label = '在 Folio 查看共同资料'
  if (status === 'loading' || readOnly) {
    return <IconButton className="folio-source-mark" disabled icon={<FolioMark />} label={status === 'loading' ? '正在加载 Folio 资料' : label} />
  }

  const search = new URLSearchParams({ view: viewForSourceTable(table) })
  if (status === 'mapped') {
    search.set('sourceApp', 'formdesk')
    search.set('sourceTable', table)
    search.set('sourceId', sourceId)
    if (kind) search.set('sourceKind', kind)
  }

  return (
    <a
      aria-label={label}
      className="icon-button icon-button--light folio-source-mark"
      href={folioWorkspaceHref(search)}
      rel="noreferrer"
      target="_blank"
      title={label}
    >
      <FolioMark />
    </a>
  )
}
