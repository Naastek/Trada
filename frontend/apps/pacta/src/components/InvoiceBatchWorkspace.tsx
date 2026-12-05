import { useEffect, useMemo, useRef, useState } from 'react'
import { FileText, Send, Trash2, X } from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FileInput, TextAreaField } from '@trada/ui/form'
import { ErrorState, MicroStatus } from '@trada/ui/states'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { api, ApiError, toast } from '../api'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceSubmission,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
} from '../types'
import {
  buildInvoiceLinkGraph,
  buildInvoiceLinkOptions,
  canSubmitInvoices,
  formatInvoiceFileByteSize,
  INVOICE_SUBMISSION_KIND_LABELS,
  readValidatedInvoiceFile,
  recognizePreparedInvoiceFile,
  sanitizeClientInvoicePreview,
  type InvoiceLinkOption,
  type InvoicePreviewState,
  type PreparedInvoiceFile,
} from '../utils/invoiceSubmission'
import { InvoiceLinkSelector } from './InvoiceLinkSelector'
import { InvoiceAccessBanners, InvoicePreviewIdentityCard } from './InvoicePreviewIdentityCard'

interface InvoiceDraftCardState {
  id: string
  fileName: string
  byteSize: number
  encodedFile: PreparedInvoiceFile | null
  recognizing: boolean
  previewResult: InvoicePreviewState | null
  submissionKind: PactaInvoiceSubmissionKind
  selectedLinks: PactaInvoiceSubmissionLink[]
  wholeContractIds: Set<string>
  submitterNote: string
  status: 'editing' | 'submitting' | 'submitted' | 'failed'
  submitError: string
  submittedSubmission: PactaInvoiceSubmission | null
}

const EMPTY_EXPENSES: PactaBusinessExpenseView[] = []

let nextDraftCounter = 1
function createDraftId(): string {
  nextDraftCounter += 1
  return `inv-draft-${Date.now()}-${nextDraftCounter}`
}

export function InvoiceBatchWorkspace({
  actor,
  contracts,
  batches,
  expenses = EMPTY_EXPENSES,
  onSubmitted,
}: {
  actor: PactaActor | null
  contracts: ReadonlyArray<PactaContractSummary>
  batches: ReadonlyArray<PactaDispatchBatch>
  expenses?: ReadonlyArray<PactaBusinessExpenseView>
  onSubmitted: () => void | Promise<void>
}) {
  const readOnlyPreview = isReadOnlyPreviewActive()
  const hasSubmitPermission = canSubmitInvoices(actor)
  const writeBlocked = readOnlyPreview || !hasSubmitPermission

  const [drafts, setDrafts] = useState<InvoiceDraftCardState[]>([])
  const [uploadError, setUploadError] = useState('')
  const [batchSubmitting, setBatchSubmitting] = useState(false)

  const mountedRef = useRef(true)
  const draftsRef = useRef(drafts)

  useEffect(() => {
    draftsRef.current = drafts
  }, [drafts])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const graph = useMemo(
    () => buildInvoiceLinkGraph(contracts, batches, expenses),
    [contracts, batches, expenses],
  )
  const optionByKey = useMemo(() => {
    const opts = buildInvoiceLinkOptions(contracts, batches, expenses)
    return new Map<string, InvoiceLinkOption>(opts.map((o) => [o.key, o]))
  }, [contracts, batches, expenses])

  // Detect duplicate files within the current batch queue
  const localDuplicateById = useMemo(() => {
    const map = new Map<string, string>()
    const seenBase64 = new Map<string, string>()
    for (const draft of drafts) {
      if (draft.status === 'submitted' || !draft.encodedFile) continue
      const firstFileName = seenBase64.get(draft.encodedFile.base64)
      if (firstFileName) {
        map.set(draft.id, `当前待提交列表中已存在相同文件（${firstFileName}），请勿重复提交`)
      } else {
        seenBase64.set(draft.encodedFile.base64, draft.fileName)
      }
    }
    return map
  }, [drafts])

  const updateDraft = (draftId: string, updater: (prev: InvoiceDraftCardState) => InvoiceDraftCardState) => {
    setDrafts((prev) => prev.map((d) => (d.id === draftId ? updater(d) : d)))
  }

  const removeDraft = (draftId: string) => {
    setDrafts((prev) => prev.filter((d) => d.id !== draftId))
  }

  const handleFilesSelect = async (files: File[]) => {
    setUploadError('')
    if (files.length === 0) return
    if (writeBlocked) {
      setUploadError(readOnlyPreview ? '只读模拟期间禁止上传或识别发票' : '当前账号没有发票上传与提交权限')
      return
    }

    const errors: string[] = []
    const addedDrafts: Array<{ draft: InvoiceDraftCardState; prepared: PreparedInvoiceFile }> = []

    for (const file of files) {
      try {
        const prepared = await readValidatedInvoiceFile(file)
        const id = createDraftId()
        const draft: InvoiceDraftCardState = {
          id,
          fileName: prepared.fileName,
          byteSize: prepared.byteSize,
          encodedFile: prepared,
          recognizing: true,
          previewResult: null,
          submissionKind: 'sale_invoice',
          selectedLinks: [],
          wholeContractIds: new Set(),
          submitterNote: '',
          status: 'editing',
          submitError: '',
          submittedSubmission: null,
        }
        addedDrafts.push({ draft, prepared })
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : '发票文件无效'
        errors.push(`${file.name}：${msg}`)
      }
    }

    if (errors.length > 0) {
      setUploadError(errors.join('；'))
    }
    if (addedDrafts.length === 0) return

    setDrafts((prev) => [...prev, ...addedDrafts.map((x) => x.draft)])

    await Promise.all(
      addedDrafts.map(async ({ draft, prepared }) => {
        const { result, fatalError } = await recognizePreparedInvoiceFile(prepared)
        if (!mountedRef.current) return
        setDrafts((prev) => {
          if (!prev.some((d) => d.id === draft.id)) return prev
          if (fatalError) {
            return prev.map((d) =>
              d.id === draft.id
                ? {
                    ...d,
                    recognizing: false,
                    encodedFile: null,
                    status: 'failed',
                    submitError: fatalError,
                  }
                : d,
            )
          }
          return prev.map((d) =>
            d.id === draft.id
              ? {
                  ...d,
                  recognizing: false,
                  previewResult: result,
                }
              : d,
          )
        })
      }),
    )
  }

  const isDraftReady = (draft: InvoiceDraftCardState): boolean => {
    if (writeBlocked || draft.status === 'submitted' || draft.status === 'submitting') return false
    if (draft.recognizing || !draft.encodedFile) return false
    if (draft.previewResult?.duplicateWarning || localDuplicateById.get(draft.id)) return false
    return draft.selectedLinks.length > 0
  }

  const readyDrafts = drafts.filter(isDraftReady)
  const submittedCount = drafts.filter((d) => d.status === 'submitted').length
  const failedCount = drafts.filter((d) => d.status === 'failed').length

  const submitSingleDraft = async (draft: InvoiceDraftCardState): Promise<boolean> => {
    if (writeBlocked) {
      updateDraft(draft.id, (d) => ({
        ...d,
        status: 'failed',
        submitError: readOnlyPreview ? '只读模拟期间禁止提交发票' : '当前账号没有发票提交权限',
      }))
      return false
    }
    if (!draft.encodedFile) {
      updateDraft(draft.id, (d) => ({ ...d, status: 'failed', submitError: '发票文件无效或尚未就绪' }))
      return false
    }
    if (draft.selectedLinks.length === 0) {
      updateDraft(draft.id, (d) => ({
        ...d,
        status: 'failed',
        submitError: '请至少选择一个关联合同、订单或业务费用',
      }))
      return false
    }
    const dupMsg = draft.previewResult?.duplicateWarning || localDuplicateById.get(draft.id)
    if (dupMsg) {
      updateDraft(draft.id, (d) => ({ ...d, status: 'failed', submitError: dupMsg }))
      return false
    }

    updateDraft(draft.id, (d) => ({ ...d, status: 'submitting', submitError: '' }))
    try {
      const sanitizedPreview = sanitizeClientInvoicePreview(draft.previewResult?.preview)
      const res = await api.createInvoiceSubmission({
        submissionKind: draft.submissionKind,
        base64: draft.encodedFile.base64,
        mimeType: draft.encodedFile.mimeType,
        fileName: draft.encodedFile.fileName,
        links: draft.selectedLinks,
        submitterNote: draft.submitterNote.trim(),
        previewRecognition: sanitizedPreview,
      })
      if (!mountedRef.current) return true
      updateDraft(draft.id, (d) => ({
        ...d,
        status: 'submitted',
        submitError: '',
        submittedSubmission: res.submission,
      }))
      return true
    } catch (cause) {
      const msg = cause instanceof ApiError ? cause.message : '提交发票失败，请稍后重试'
      if (mountedRef.current) {
        updateDraft(draft.id, (d) => ({ ...d, status: 'failed', submitError: msg }))
      }
      return false
    }
  }

  const handleSubmitOne = async (draftId: string) => {
    const draft = draftsRef.current.find((d) => d.id === draftId)
    if (!draft) return
    const ok = await submitSingleDraft(draft)
    if (ok) {
      const latest = draftsRef.current.find((d) => d.id === draftId)?.submittedSubmission
      toast(latest ? `发票投递单 ${latest.code} 已提交财务核验` : '发票已提交财务核验')
      await onSubmitted()
    }
  }

  const handleBatchSubmit = async () => {
    const targets = draftsRef.current.filter(isDraftReady)
    if (targets.length === 0 || batchSubmitting) return

    setBatchSubmitting(true)
    let okCount = 0
    let failCount = 0
    try {
      for (const target of targets) {
        const latest = draftsRef.current.find((d) => d.id === target.id)
        if (!latest || !isDraftReady(latest)) continue
        const ok = await submitSingleDraft(latest)
        if (ok) okCount += 1
        else failCount += 1
      }
      if (okCount > 0) {
        await onSubmitted()
      }
      if (failCount === 0 && okCount > 0) {
        toast(`已批量提交 ${okCount} 张发票进入财务核验`)
      } else if (failCount > 0) {
        toast(`批量提交完成：${okCount} 张成功，${failCount} 张失败，请调整失败项后重提`, 'error')
      }
    } finally {
      if (mountedRef.current) setBatchSubmitting(false)
    }
  }

  const clearSubmitted = () => {
    setDrafts((prev) => prev.filter((d) => d.status !== 'submitted'))
  }

  const clearAll = () => {
    setDrafts([])
    setUploadError('')
  }

  return (
    <div className="pacta-invoice-composer">
      <InvoiceAccessBanners readOnlyPreview={readOnlyPreview} hasSubmitPermission={hasSubmitPermission} />

      <FileInput
        label="上传发票原件（支持批量选择或拖拽）"
        files={[]}
        multiple
        accept="application/pdf,image/png,image/jpeg"
        formats={['PDF', 'PNG', 'JPG']}
        placeholder=""
        instruction="选择、拖拽或粘贴文件"
        description="支持一次上传 1 张或多张 PDF / PNG / JPG（≤ 10 MB），每张独立识票并配对合同/订单或费用（不回显任何金额）"
        error={uploadError || undefined}
        disabled={writeBlocked || batchSubmitting}
        onFilesSelect={(files) => void handleFilesSelect(files)}
        onReject={(msg) => setUploadError(msg)}
      />

      {drafts.length > 0 ? (
        <>
          {(drafts.length > 1 || submittedCount > 0) ? (
            <div className="pacta-invoice-batch-bar" role="region" aria-label="批量发票提交操作栏">
              <div className="pacta-invoice-batch-bar__summary">
                <span>共 {drafts.length} 张发票</span>
                <MicroStatus tone={readyDrafts.length > 0 ? 'ok' : 'neutral'}>
                  {readyDrafts.length} 张就绪
                </MicroStatus>
                {submittedCount > 0 ? (
                  <MicroStatus tone="ok">{submittedCount} 张已提交</MicroStatus>
                ) : null}
                {failedCount > 0 ? (
                  <MicroStatus tone="danger">{failedCount} 张失败</MicroStatus>
                ) : null}
              </div>
              <div className="pacta-invoice-batch-bar__actions">
                {submittedCount > 0 ? (
                  <Button disabled={batchSubmitting} onClick={clearSubmitted}>
                    清除已提交
                  </Button>
                ) : null}
                <Button variant="danger-subtle" icon={<Trash2 size={14} aria-hidden="true" />} disabled={batchSubmitting} onClick={clearAll}>
                  清空列表
                </Button>
                {drafts.length > 1 ? (
                  <Button
                    variant="primary"
                    icon={<Send size={14} aria-hidden="true" />}
                    disabled={writeBlocked || batchSubmitting || readyDrafts.length === 0}
                    loading={batchSubmitting}
                    loadingLabel="正在批量提交…"
                    onClick={() => void handleBatchSubmit()}
                  >
                    {`批量提交全部就绪发票 (${readyDrafts.length})`}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="pacta-invoice-draft-list" aria-label="待提交发票卡片列表">
            {drafts.map((draft, index) => {
              const localDup = localDuplicateById.get(draft.id) ?? null
              const hasDuplicateBlocker = Boolean(draft.previewResult?.duplicateWarning || localDup)
              const ready = isDraftReady(draft)
              const isSubmitted = draft.status === 'submitted'
              const isSubmitting = draft.status === 'submitting'
              const cardDisabled = writeBlocked || isSubmitting || batchSubmitting || isSubmitted

              const cardStatusNode = isSubmitted ? (
                <MicroStatus tone="ok">
                  已提交{draft.submittedSubmission ? ` · ${draft.submittedSubmission.code}` : ''}
                </MicroStatus>
              ) : draft.status === 'failed' ? (
                <MicroStatus tone="danger">提交失败</MicroStatus>
              ) : draft.recognizing ? (
                <MicroStatus tone="info">识票中</MicroStatus>
              ) : hasDuplicateBlocker ? (
                <MicroStatus tone="danger" blocker>
                  重复拦截
                </MicroStatus>
              ) : draft.selectedLinks.length === 0 ? (
                <MicroStatus tone="warning">待关联业务对象</MicroStatus>
              ) : (
                <MicroStatus tone="ok">就绪</MicroStatus>
              )

              return (
                <article
                  key={draft.id}
                  className={
                    isSubmitted
                      ? 'pacta-invoice-draft-card pacta-invoice-draft-card--submitted'
                      : draft.status === 'failed'
                        ? 'pacta-invoice-draft-card pacta-invoice-draft-card--failed'
                        : 'pacta-invoice-draft-card'
                  }
                  aria-label={`发票卡片 ${draft.fileName}`}
                >
                  <div className="pacta-invoice-draft-card__head">
                    <div className="pacta-invoice-draft-card__file">
                      <FileText size={15} aria-hidden="true" />
                      <span className="pacta-cell-primary">{`#${index + 1} ${draft.fileName}`}</span>
                      <span className="pacta-cell-secondary">{formatInvoiceFileByteSize(draft.byteSize)}</span>
                      {cardStatusNode}
                    </div>
                    <TextAction
                      danger
                      icon={<X size={13} aria-hidden="true" />}
                      disabled={isSubmitting || batchSubmitting}
                      onClick={() => removeDraft(draft.id)}
                    >
                      移除
                    </TextAction>
                  </div>

                  {isSubmitted ? (
                    <div className="pacta-invoice-draft-card__submitted-summary">
                      <span>
                        已提交财务核验 · {INVOICE_SUBMISSION_KIND_LABELS[draft.submissionKind]} · 已关联{' '}
                        {draft.selectedLinks.length} 项业务对象
                      </span>
                      {draft.submittedSubmission?.code ? (
                        <span className="pacta-row-code">{draft.submittedSubmission.code}</span>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <div className="pacta-invoice-composer__grid">
                        <div className="pacta-invoice-composer__col">
                          <div className="pacta-invoice-composer__row">
                            <span className="pacta-invoice-composer__label">票据类型</span>
                            <SegmentedControl
                              ariaLabel={`票据类型 ${draft.fileName}`}
                              disabled={cardDisabled}
                              value={draft.submissionKind}
                              onChange={(v) =>
                                updateDraft(draft.id, (d) => ({
                                  ...d,
                                  submissionKind: v as PactaInvoiceSubmissionKind,
                                  submitError: '',
                                }))
                              }
                              options={[
                                { value: 'sale_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.sale_invoice },
                                { value: 'purchase_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.purchase_invoice },
                                { value: 'freight_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.freight_invoice },
                              ]}
                            />
                          </div>

                          <InvoicePreviewIdentityCard
                            recognizing={draft.recognizing}
                            previewResult={draft.previewResult}
                            localDuplicateWarning={localDup}
                          />

                          <TextAreaField
                            label="提交备注（仅非金额交接说明）"
                            value={draft.submitterNote}
                            onChange={(val) =>
                              updateDraft(draft.id, (d) => ({ ...d, submitterNote: val }))
                            }
                            maxLength={500}
                            rows={2}
                            disabled={cardDisabled}
                            placeholder="例如：月结首批出库对应发票，请核对关联批次"
                          />
                        </div>

                        <div className="pacta-invoice-composer__col">
                          <InvoiceLinkSelector
                            submissionKind={draft.submissionKind}
                            preview={draft.previewResult?.preview ?? null}
                            graph={graph}
                            optionByKey={optionByKey}
                            selectedLinks={draft.selectedLinks}
                            wholeContractIds={draft.wholeContractIds}
                            disabled={cardDisabled}
                            onChange={(next) =>
                              updateDraft(draft.id, (d) => ({
                                ...d,
                                selectedLinks: next.links,
                                wholeContractIds: next.wholeContractIds,
                                submitError: '',
                                status: d.status === 'failed' ? 'editing' : d.status,
                              }))
                            }
                          />
                        </div>
                      </div>

                      {draft.submitError ? <ErrorState message={draft.submitError} /> : null}

                      <div className="pacta-invoice-composer__actions">
                        <Button
                          variant={drafts.length === 1 ? 'primary' : 'secondary'}
                          icon={<Send size={14} aria-hidden="true" />}
                          disabled={!ready || batchSubmitting}
                          loading={isSubmitting}
                          loadingLabel="正在提交…"
                          onClick={() => void handleSubmitOne(draft.id)}
                        >
                          {drafts.length === 1 ? '提交财务核验' : '提交此张'}
                        </Button>
                      </div>
                    </>
                  )}
                </article>
              )
            })}
          </div>
        </>
      ) : null}
    </div>
  )
}
