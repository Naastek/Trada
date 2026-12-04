import { Modal } from '@trada/ui/surfaces'
import type {
  PactaActor,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceSubmission,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
} from '../types'
import { InvoiceSubmissionComposer } from './InvoiceSubmissionComposer'

export interface InvoiceSubmissionModalRequest {
  mode: 'create' | 'resubmit'
  title: string
  resubmitTarget?: PactaInvoiceSubmission | null
  initialKind?: PactaInvoiceSubmissionKind
  initialLinks?: PactaInvoiceSubmissionLink[]
  initialNote?: string
}

export function InvoiceSubmissionModal({
  request,
  actor,
  contracts,
  batches,
  onClose,
  onSubmitted,
}: {
  request: InvoiceSubmissionModalRequest | null
  actor: PactaActor | null
  contracts: ReadonlyArray<PactaContractSummary>
  batches: ReadonlyArray<PactaDispatchBatch>
  onClose: () => void
  onSubmitted: (submission: PactaInvoiceSubmission) => void | Promise<void>
}) {
  return (
    <Modal
      open={Boolean(request)}
      onClose={onClose}
      title={request?.title ?? '提交关联发票'}
      mobilePresentation="sheet"
    >
      {request ? (
        <InvoiceSubmissionComposer
          actor={actor}
          contracts={contracts}
          batches={batches}
          mode={request.mode}
          resubmitTarget={request.resubmitTarget}
          initialKind={request.initialKind}
          initialLinks={request.initialLinks}
          initialNote={request.initialNote}
          compact
          onCancel={onClose}
          onSubmitted={async (submission) => {
            await onSubmitted(submission)
            onClose()
          }}
        />
      ) : null}
    </Modal>
  )
}
