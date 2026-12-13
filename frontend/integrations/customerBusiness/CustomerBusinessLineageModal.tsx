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
  onOpenDispatchBatch?: (dispatchBatchId: string) => void
}

export function CustomerBusinessLineageModal({
  api,
  anchor,
  onClose,
  onSwitchAnchor,
  onOpenDispatchBatch,
}: CustomerBusinessLineageModalProps) {
  const [loadedTitle, setLoadedTitle] = useState<string | null>(null)

  useEffect(() => {
    setLoadedTitle(null)
  }, [anchor?.anchorKind, anchor?.anchorId, anchor?.customerKey])

  const handlePayloadLoaded = useCallback((payload: CustomerBusinessLineagePayload) => {
    setLoadedTitle(payload.anchor.title)
  }, [])

  const modalTitle = loadedTitle
    ? `业务往来链路 · ${loadedTitle}`
    : anchor
      ? `业务往来链路 · ${anchor.label}`
      : '业务往来链路'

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
        onOpenDispatchBatch={onOpenDispatchBatch}
        onPayloadLoaded={handlePayloadLoaded}
        variant="modal"
        active={Boolean(anchor)}
      />
    </Modal>
  )
}
