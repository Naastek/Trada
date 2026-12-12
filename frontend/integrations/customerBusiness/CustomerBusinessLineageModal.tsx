import { useCallback, useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import { Modal } from '@trada/ui/surfaces'
import {
  CustomerBusinessLineageCanvas,
  type CustomerBusinessLineageAnchor,
} from './CustomerBusinessLineageCanvas'
import type { CustomerBusinessApiClient, CustomerBusinessLineagePayload } from './types'

export type { CustomerBusinessLineageAnchor }

export interface CustomerBusinessLineageModalProps {
  api: CustomerBusinessApiClient
  anchor: CustomerBusinessLineageAnchor | null
  onClose: () => void
  onSwitchAnchor: (next: CustomerBusinessLineageAnchor) => void
}

export function CustomerBusinessLineageModal({
  api,
  anchor,
  onClose,
  onSwitchAnchor,
}: CustomerBusinessLineageModalProps) {
  const [loadedTitle, setLoadedTitle] = useState<string | null>(null)

  useEffect(() => {
    setLoadedTitle(null)
  }, [anchor?.anchorKind, anchor?.anchorId, anchor?.customerKey])

  const handlePayloadLoaded = useCallback((payload: CustomerBusinessLineagePayload) => {
    setLoadedTitle(payload.anchor.title)
  }, [])

  const modalTitle = loadedTitle
    ? `上下游拆分与归属链路 · ${loadedTitle}`
    : anchor
      ? `上下游拆分与归属链路 · ${anchor.label}`
      : '上下游拆分与归属链路'

  return (
    <Modal
      open={Boolean(anchor)}
      onClose={onClose}
      title={modalTitle}
      titleIcon={<GitBranch size={17} />}
      className="cbp-lineage-modal"
      mobilePresentation="sheet"
    >
      <CustomerBusinessLineageCanvas
        api={api}
        anchor={anchor}
        onSwitchAnchor={onSwitchAnchor}
        onPayloadLoaded={handlePayloadLoaded}
        defaultViewMode="focus"
        variant="modal"
        active={Boolean(anchor)}
      />
    </Modal>
  )
}
