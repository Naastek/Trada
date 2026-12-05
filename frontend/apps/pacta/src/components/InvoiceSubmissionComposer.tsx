import { useEffect, useMemo, useState } from 'react'
import { Send } from 'lucide-react'
import { Button, SegmentedControl } from '@trada/ui/controls'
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
  expandInitialInvoiceLinks,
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

export interface InvoiceSubmissionComposerProps {
  actor: PactaActor | null
  contracts: ReadonlyArray<PactaContractSummary>
  batches: ReadonlyArray<PactaDispatchBatch>
  expenses?: ReadonlyArray<PactaBusinessExpenseView>
  mode?: 'create' | 'resubmit'
  resubmitTarget?: PactaInvoiceSubmission | null
  initialKind?: PactaInvoiceSubmissionKind
  initialLinks?: PactaInvoiceSubmissionLink[]
  initialNote?: string
  compact?: boolean
  onCancel?: () => void
  onSubmitted: (submission: PactaInvoiceSubmission) => void | Promise<void>
}

const EMPTY_LINKS: PactaInvoiceSubmissionLink[] = []
const EMPTY_EXPENSES: PactaBusinessExpenseView[] = []

export function InvoiceSubmissionComposer({
  actor,
  contracts,
  batches,
  expenses = EMPTY_EXPENSES,
  mode = 'create',
  resubmitTarget = null,
  initialKind = 'sale_invoice',
  initialLinks = EMPTY_LINKS,
  initialNote = '',
  compact = false,
  onCancel,
  onSubmitted,
}: InvoiceSubmissionComposerProps) {
  const readOnlyPreview = isReadOnlyPreviewActive()
  const hasSubmitPermission = canSubmitInvoices(actor)
  const writeBlocked = readOnlyPreview || !hasSubmitPermission

  const graph = useMemo(
    () => buildInvoiceLinkGraph(contracts, batches, expenses),
    [contracts, batches, expenses],
  )
  const optionByKey = useMemo(() => {
    const opts = buildInvoiceLinkOptions(contracts, batches, expenses)
    return new Map<string, InvoiceLinkOption>(opts.map((o) => [o.key, o]))
  }, [contracts, batches, expenses])

  const initialSeed = useMemo(
    () => expandInitialInvoiceLinks(resubmitTarget ? resubmitTarget.links : initialLinks, graph),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resubmitTarget?.id, initialLinks, graph],
  )

  const [submissionKind, setSubmissionKind] = useState<PactaInvoiceSubmissionKind>(
    resubmitTarget?.submissionKind ?? initialKind,
  )
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [encodedFile, setEncodedFile] = useState<PreparedInvoiceFile | null>(null)
  const [fileError, setFileError] = useState('')
  const [recognizing, setRecognizing] = useState(false)
  const [previewResult, setPreviewResult] = useState<InvoicePreviewState | null>(() =>
    resubmitTarget?.previewRecognition
      ? {
          preview: sanitizeClientInvoicePreview(resubmitTarget.previewRecognition),
          duplicateWarning: null,
          fallbackToManual: false,
          warning: null,
        }
      : null,
  )

  const [selectedLinks, setSelectedLinks] = useState<PactaInvoiceSubmissionLink[]>(() => initialSeed.links)
  const [wholeContractIds, setWholeContractIds] = useState<Set<string>>(() => initialSeed.wholeContractIds)
  const [submitterNote, setSubmitterNote] = useState(resubmitTarget?.submitterNote ?? initialNote)
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const initialLinksSignature = useMemo(() => JSON.stringify(initialLinks), [initialLinks])
  const resubmitTargetId = resubmitTarget?.id ?? null

  useEffect(() => {
    const expanded = expandInitialInvoiceLinks(resubmitTarget ? resubmitTarget.links : initialLinks, graph)
    if (resubmitTarget) {
      setSubmissionKind(resubmitTarget.submissionKind)
      setSelectedLinks(expanded.links)
      setWholeContractIds(expanded.wholeContractIds)
      setSubmitterNote(resubmitTarget.submitterNote)
      setPreviewResult(
        resubmitTarget.previewRecognition
          ? {
              preview: sanitizeClientInvoicePreview(resubmitTarget.previewRecognition),
              duplicateWarning: null,
              fallbackToManual: false,
              warning: null,
            }
          : null,
      )
      setSelectedFile(null)
      setEncodedFile(null)
      setFileError('')
      setSubmitError('')
      return
    }
    setSubmissionKind(initialKind)
    setSelectedLinks(expanded.links)
    setWholeContractIds(expanded.wholeContractIds)
    setSubmitterNote(initialNote)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resubmitTargetId, initialKind, initialLinksSignature, initialNote])

  const handleSelectFile = async (file: File | null) => {
    setFileError('')
    setSubmitError('')
    if (!file) {
      setSelectedFile(null)
      setEncodedFile(null)
      if (!resubmitTarget) setPreviewResult(null)
      return
    }
    if (writeBlocked) {
      setFileError(readOnlyPreview ? '只读模拟期间禁止上传或识别发票' : '当前账号没有发票上传与提交权限')
      return
    }

    let prepared: PreparedInvoiceFile
    try {
      prepared = await readValidatedInvoiceFile(file)
    } catch (cause) {
      setSelectedFile(null)
      setEncodedFile(null)
      setPreviewResult(null)
      setFileError(cause instanceof Error ? cause.message : '发票文件无效')
      return
    }

    setSelectedFile(file)
    setEncodedFile(prepared)
    setRecognizing(true)
    setPreviewResult(null)
    try {
      const { result, fatalError } = await recognizePreparedInvoiceFile(prepared)
      if (fatalError) {
        setFileError(fatalError)
        setSelectedFile(null)
        setEncodedFile(null)
      } else {
        setPreviewResult(result)
      }
    } finally {
      setRecognizing(false)
    }
  }

  const isResubmit = mode === 'resubmit' && Boolean(resubmitTarget)
  const hasDuplicateBlocker = Boolean(previewResult?.duplicateWarning)
  const canExecuteSubmit =
    !writeBlocked &&
    !submitting &&
    !recognizing &&
    !hasDuplicateBlocker &&
    selectedLinks.length > 0 &&
    (isResubmit || Boolean(encodedFile))

  const handleSubmit = async () => {
    if (writeBlocked) {
      setSubmitError(readOnlyPreview ? '只读模拟期间禁止提交发票' : '当前账号没有发票提交权限')
      return
    }
    if (!isResubmit && !encodedFile) {
      setSubmitError('请先上传发票 PDF 或图片文件')
      return
    }
    if (selectedLinks.length === 0) {
      setSubmitError('请至少选择一个关联合同、订单或业务费用')
      return
    }
    if (hasDuplicateBlocker) {
      setSubmitError(previewResult?.duplicateWarning || '该发票文件已存在活跃投递记录，请勿重复提交')
      return
    }

    setSubmitting(true)
    setSubmitError('')
    try {
      const sanitizedPreview = sanitizeClientInvoicePreview(previewResult?.preview)
      if (isResubmit && resubmitTarget) {
        const res = await api.resubmitInvoiceSubmission(resubmitTarget.id, {
          ...(encodedFile
            ? {
                base64: encodedFile.base64,
                mimeType: encodedFile.mimeType,
                fileName: encodedFile.fileName,
              }
            : {}),
          links: selectedLinks,
          submitterNote: submitterNote.trim(),
          previewRecognition: sanitizedPreview,
        })
        toast(`投递单 ${res.submission.code} 已重新提交财务核验`)
        await onSubmitted(res.submission)
      } else if (encodedFile) {
        const res = await api.createInvoiceSubmission({
          submissionKind,
          base64: encodedFile.base64,
          mimeType: encodedFile.mimeType,
          fileName: encodedFile.fileName,
          links: selectedLinks,
          submitterNote: submitterNote.trim(),
          previewRecognition: sanitizedPreview,
        })
        toast(`发票投递单 ${res.submission.code} 已提交财务核验`)
        setSelectedFile(null)
        setEncodedFile(null)
        setPreviewResult(null)
        setSubmitterNote('')
        if (!compact) {
          setSelectedLinks([])
          setWholeContractIds(new Set())
        }
        await onSubmitted(res.submission)
      }
    } catch (cause) {
      setSubmitError(cause instanceof ApiError ? cause.message : '提交发票失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="pacta-invoice-composer">
      <InvoiceAccessBanners readOnlyPreview={readOnlyPreview} hasSubmitPermission={hasSubmitPermission} />

      {isResubmit && resubmitTarget?.returnReasonLabel ? (
        <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="status">
          <MicroStatus tone="danger" blocker>
            退回原因：{resubmitTarget.returnReasonLabel}
          </MicroStatus>
          <span className="pacta-cell-secondary">原投递单 {resubmitTarget.code}</span>
        </div>
      ) : null}

      <div className={compact ? 'pacta-invoice-composer__grid pacta-invoice-composer__grid--compact' : 'pacta-invoice-composer__grid'}>
        <div className="pacta-invoice-composer__col">
          <div className="pacta-invoice-composer__row">
            <span className="pacta-invoice-composer__label">票据类型</span>
            <SegmentedControl
              ariaLabel="票据类型"
              disabled={writeBlocked || isResubmit || submitting}
              value={submissionKind}
              onChange={(v) => setSubmissionKind(v as PactaInvoiceSubmissionKind)}
              options={[
                { value: 'sale_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.sale_invoice },
                { value: 'purchase_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.purchase_invoice },
                { value: 'freight_invoice', label: INVOICE_SUBMISSION_KIND_LABELS.freight_invoice },
              ]}
            />
          </div>

          <FileInput
            label={isResubmit ? '替换发票文件（可选）' : '上传发票原件'}
            file={selectedFile}
            accept="application/pdf,image/png,image/jpeg"
            formats={['PDF', 'PNG', 'JPG']}
            placeholder=""
            instruction="选择、拖拽或粘贴文件"
            description={
              isResubmit && !selectedFile && resubmitTarget
                ? `当前沿用原文件：${resubmitTarget.fileName}（${formatInvoiceFileByteSize(resubmitTarget.byteSize)}）`
                : '支持 PDF / PNG / JPG（≤ 10 MB），上传后自动识别票号、日期与购销方（不回显任何金额）'
            }
            error={fileError || undefined}
            disabled={writeBlocked || submitting || recognizing}
            onFileSelect={(file) => void handleSelectFile(file)}
            onReject={(msg) => setFileError(msg)}
          />

          <InvoicePreviewIdentityCard recognizing={recognizing} previewResult={previewResult} />

          <TextAreaField
            label="提交备注（仅非金额交接说明）"
            value={submitterNote}
            onChange={setSubmitterNote}
            maxLength={500}
            rows={2}
            disabled={writeBlocked || submitting}
            placeholder="例如：月结首批出库对应发票，请核对关联批次"
          />
        </div>

        <div className="pacta-invoice-composer__col">
          <InvoiceLinkSelector
            submissionKind={submissionKind}
            preview={previewResult?.preview ?? null}
            graph={graph}
            optionByKey={optionByKey}
            selectedLinks={selectedLinks}
            wholeContractIds={wholeContractIds}
            disabled={writeBlocked || submitting}
            onChange={(next) => {
              setSelectedLinks(next.links)
              setWholeContractIds(next.wholeContractIds)
            }}
          />
        </div>
      </div>

      {submitError ? <ErrorState message={submitError} /> : null}

      <div className="pacta-invoice-composer__actions">
        {onCancel ? (
          <Button disabled={submitting} onClick={onCancel}>
            取消
          </Button>
        ) : null}
        <Button
          variant="primary"
          icon={<Send size={14} aria-hidden="true" />}
          disabled={!canExecuteSubmit}
          loading={submitting}
          loadingLabel={isResubmit ? '正在重提…' : '正在提交…'}
          onClick={() => void handleSubmit()}
        >
          {isResubmit ? '重新提交核验' : '提交财务核验'}
        </Button>
      </div>
    </div>
  )
}
