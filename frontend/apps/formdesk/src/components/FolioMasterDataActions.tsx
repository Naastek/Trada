import { useState } from 'react'
import type { BootstrapPayload } from '../../shared/types'
import { FolioSelectionDialog } from './FolioSelectionDialog'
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
  selection,
}: {
  resource: FolioViewResource
  disabled?: boolean
  selection?: { bootstrap: BootstrapPayload; onSaved: (boot: BootstrapPayload) => void }
}) {
  const [open, setOpen] = useState(false)
  const label = `查看${folioViewLabels[resource]}资料`
  const icon = <ExternalLink aria-hidden="true" size={15} />
  if (disabled) return <Button disabled icon={icon}>{label}</Button>

  const search = new URLSearchParams({ view: folioCreateKind[resource] })
  return (
    <>
    {selection ? <Button variant="primary" onClick={() => setOpen(true)}>添加{folioViewLabels[resource]}</Button> : null}
    <ButtonLink icon={icon} href={folioWorkspaceHref(search)} rel="noreferrer" target="_blank">
      {label}
    </ButtonLink>
    {open && selection ? <FolioSelectionDialog resource={resource} bootstrap={selection.bootstrap} onClose={() => setOpen(false)} onSaved={selection.onSaved} /> : null}
    </>
  )
}
