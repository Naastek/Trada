import { ExternalLink } from 'lucide-react'
import { Button, ButtonLink } from '@trada/ui/controls'

import {
  folioCreateKind,
  folioViewLabels,
  folioWorkspaceHref,
  type FolioViewResource,
} from './folioCatalog'

export function FolioMasterDataActions({
  resource,
  disabled = false,
}: {
  resource: FolioViewResource
  disabled?: boolean
}) {
  const label = `查看${folioViewLabels[resource]}资料`
  const icon = <ExternalLink aria-hidden="true" size={15} />
  if (disabled) return <Button disabled icon={icon}>{label}</Button>

  const search = new URLSearchParams({ view: folioCreateKind[resource] })
  return (
    <ButtonLink icon={icon} href={folioWorkspaceHref(search)} rel="noreferrer" target="_blank">
      {label}
    </ButtonLink>
  )
}
