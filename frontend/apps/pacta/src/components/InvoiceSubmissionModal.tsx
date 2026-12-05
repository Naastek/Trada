import { useEffect, useState } from 'react'
import { Modal } from '@trada/ui/surfaces'
import { api } from '../api'
import { pactaBusinessExpensesCache } from '../dataCache'
import type {
  PactaActor,
  PactaBusinessExpenseView,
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
  expenses,
  onClose,
  onSubmitted,
}: {
  request: InvoiceSubmissionModalRequest | null
  actor: PactaActor | null
  contracts: ReadonlyArray<PactaContractSummary>
  batches: ReadonlyArray<PactaDispatchBatch>
  expenses?: ReadonlyArray<PactaBusinessExpenseView>
  onClose: () => void
  onSubmitted: (submission: PactaInvoiceSubmission) => void | Promise<void>
}) {
  const [cachedExpenses, setCachedExpenses] = useState<PactaBusinessExpenseView[]>(
    () => pactaBusinessExpensesCache.read()?.items ?? [],
  )

  useEffect(() => {
    if (!request || expenses !== undefined) return
    const existing = pactaBusinessExpensesCache.read()?.items
    if (existing) {
      setCachedExpenses(existing)
      return
    }
    if (typeof api.listBusinessExpenses !== 'function') return
    let active = true
    void api
      .listBusinessExpenses()
      .then((res) => {
        if (!active || !res?.items) return
        pactaBusinessExpensesCache.write(res, actor?.authUserId)
        setCachedExpenses(res.items)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [actor?.authUserId, expenses, request])

  const resolvedExpenses = expenses ?? cachedExpenses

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
          expenses={resolvedExpenses}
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
