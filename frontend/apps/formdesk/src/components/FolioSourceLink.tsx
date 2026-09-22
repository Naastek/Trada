import { useState } from 'react'
import { useFolioSource, type FolioSourceStatus } from './useFolioSource'
import { FolioMark } from './FolioMark'
import { FolioRecordModal } from './FolioRecordModal'

export function FolioSourceLink({
  table,
  sourceId,
  kind,
  status: suppliedStatus,
  onSaved,
}: {
  table: string
  sourceId: string
  kind?: string
  status?: FolioSourceStatus
  onSaved?: () => void
}) {
  const [open, setOpen] = useState(false)
  const resolvedStatus = useFolioSource(table, suppliedStatus === undefined ? sourceId : '', kind)
  const status = suppliedStatus ?? resolvedStatus.status
  if (status === 'forbidden') return <span role="status">共同资料需开通 Folio 权限</span>
  if (status === 'error') return <span role="status">共同资料暂不可用，请稍后重试</span>
  if (status === 'idle') return null

  return (
    <>
      <button
        aria-label={status === 'loading' ? '正在加载 Folio 资料' : '在 FormDesk 中打开 Folio 资料'}
        className="icon-button icon-button--light folio-source-mark"
        disabled={status === 'loading'}
        type="button"
        onClick={() => setOpen(true)}
      >
        <FolioMark />
        <span className="sr-only">在 FormDesk 中打开 Folio 资料</span>
      </button>
      <FolioRecordModal
        kind={kind}
        open={open}
        sourceId={sourceId}
        sourceMapped={status === 'mapped'}
        table={table}
        onClose={() => setOpen(false)}
        onSaved={onSaved}
      />
    </>
  )
}
