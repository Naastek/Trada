import type { BootstrapPayload } from '../../shared/types'
import { ExternalLink } from 'lucide-react'
import { Button, ButtonLink } from '@trada/ui/controls'

import {
  folioCreateKind,
  folioCreateSearch,
  folioViewLabels,
  folioWorkspaceHref,
  type FolioViewResource,
} from './folioCatalog'

export function FolioMasterDataActions({
  resource,
  disabled = false,
  selection,
}: {
  resource: FolioViewResource
  disabled?: boolean
  selection?: { bootstrap: BootstrapPayload; onSaved: (boot: BootstrapPayload) => void }
}) {
  const label = `查看${folioViewLabels[resource]}资料`
  const icon = <ExternalLink aria-hidden="true" size={15} />
  if (disabled) return <Button disabled icon={icon}>{label}</Button>

  const search = new URLSearchParams({ view: folioCreateKind[resource] })
  return (
    <>
    {selection ? <ButtonLink variant="primary" href={folioWorkspaceHref(folioCreateSearch(resource))} rel="noopener noreferrer" target="_blank">在 Folio 新增{folioViewLabels[resource]}</ButtonLink> : null}
    <ButtonLink icon={icon} href={folioWorkspaceHref(search)} rel="noreferrer" target="_blank">
      {label}
    </ButtonLink>
    </>
  )
}
