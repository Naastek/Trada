import type { FolioNoticeResource } from './types'
import { folioViewHref } from './types'
import folioMarkUrl from './folio-mark.svg?url'

export function FolioLogoLink({
  resource,
  className = '',
}: {
  resource: FolioNoticeResource
  className?: string
}) {
  return (
    <a
      aria-label="在 Folio 查看"
      className={['folio-logo-link', className].filter(Boolean).join(' ')}
      href={folioViewHref(resource)}
      rel="noreferrer"
      target="_blank"
    >
      <img alt="" height={20} src={folioMarkUrl} width={20} />
    </a>
  )
}
