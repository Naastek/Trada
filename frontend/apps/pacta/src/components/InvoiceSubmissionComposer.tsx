import { useEffect, useMemo, useState } from 'react'
import { FileText, Send, Sparkles, X } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, CopyButton, SegmentedControl } from '@trada/ui/controls'
import { FileInput, SearchField, TextAreaField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, InlineStatus, MicroStatus } from '@trada/ui/states'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { api, ApiError, toast } from '../api'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoicePreviewPayload,
  PactaInvoiceSubmission,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
  PactaInvoiceSubmissionLinkKind,
} from '../types'
import {
  buildInvoiceLinkOptions,
  canSubmitInvoices,
  formatInvoiceFileByteSize,
  INVOICE_PREVIEW_KIND_LABELS,
  INVOICE_SUBMISSION_KIND_LABELS,
  readValidatedInvoiceFile,
  sanitizeClientInvoicePreview,
  type InvoiceLinkOption,
} from '../utils/invoiceSubmission'

type LinkCategoryTab = 'orders' | 'vehicles' | 'contracts' | 'expenses'

function linkKindTag(kind: PactaInvoiceSubmissionLinkKind): string {
  if (kind === 'fulfillment_line') return '订单'
  if (kind === 'dispatch_batch') return '批次'
  if (kind === 'vehicle_group') return '车次'
  if (kind === 'other_cost_item') return '费用'
  return '合同'
}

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

  const [submissionKind, setSubmissionKind] = useState<PactaInvoiceSubmissionKind>(
    resubmitTarget?.submissionKind ?? initialKind,
  )
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [encodedFile, setEncodedFile] = useState<{
    base64: string
    mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
    fileName: string
    byteSize: number
  } | null>(null)
  const [fileError, setFileError] = useState('')
  const [recognizing, setRecognizing] = useState(false)
  const [previewResult, setPreviewResult] = useState<{
    preview: PactaInvoicePreviewPayload | null
    duplicateWarning: string | null
    fallbackToManual: boolean
    warning: string | null
  } | null>(() =>
    resubmitTarget?.previewRecognition
      ? {
          preview: sanitizeClientInvoicePreview(resubmitTarget.previewRecognition),
          duplicateWarning: null,
          fallbackToManual: false,
          warning: null,
        }
      : null,
  )

  const [selectedLinks, setSelectedLinks] = useState<PactaInvoiceSubmissionLink[]>(() =>
    resubmitTarget ? resubmitTarget.links : initialLinks,
  )
  const [linkCategory, setLinkCategory] = useState<LinkCategoryTab>(() => {
    const seed = resubmitTarget?.links ?? initialLinks
    if (seed.some((l) => l.linkKind === 'other_cost_item')) return 'expenses'
    if (seed.some((l) => l.linkKind === 'vehicle_group')) return 'vehicles'
    if (seed.length > 0 && seed.every((l) => l.linkKind === 'folio_contract')) return 'contracts'
    return 'orders'
  })
  const [linkQuery, setLinkQuery] = useState('')
  const [submitterNote, setSubmitterNote] = useState(resubmitTarget?.submitterNote ?? initialNote)
  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const initialLinksSignature = useMemo(() => JSON.stringify(initialLinks), [initialLinks])
  const resubmitTargetId = resubmitTarget?.id ?? null

  useEffect(() => {
    if (resubmitTarget) {
      setSubmissionKind(resubmitTarget.submissionKind)
      setSelectedLinks(resubmitTarget.links)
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
    setSelectedLinks(initialLinks)
    setSubmitterNote(initialNote)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resubmitTargetId, initialKind, initialLinksSignature, initialNote])

  const allLinkOptions = useMemo(
    () => buildInvoiceLinkOptions(contracts, batches, expenses),
    [contracts, batches, expenses],
  )
  const optionByKey = useMemo(() => {
    const map = new Map<string, InvoiceLinkOption>()
    for (const opt of allLinkOptions) map.set(opt.key, opt)
    return map
  }, [allLinkOptions])

  const selectedKeySet = useMemo(
    () => new Set(selectedLinks.map((l) => `${l.linkKind}:${l.targetId}`)),
    [selectedLinks],
  )

  const filteredOptions = useMemo(() => {
    const q = linkQuery.trim().toLowerCase()
    return allLinkOptions
      .filter((opt) => {
        if (linkCategory === 'orders') {
          return opt.linkKind === 'fulfillment_line' || opt.linkKind === 'dispatch_batch'
        }
        if (linkCategory === 'vehicles') {
          return opt.linkKind === 'vehicle_group'
        }
        if (linkCategory === 'expenses') {
          return opt.linkKind === 'other_cost_item'
        }
        return opt.linkKind === 'folio_contract'
      })
      .filter((opt) => !q || opt.searchText.includes(q) || opt.code.toLowerCase().includes(q))
      .slice(0, 60)
  }, [allLinkOptions, linkCategory, linkQuery])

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

    let prepared: {
      base64: string
      mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
      fileName: string
      byteSize: number
    }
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
      const res = await api.previewRecognizeInvoice({
        base64: prepared.base64,
        mimeType: prepared.mimeType,
        fileName: prepared.fileName,
      })
      setPreviewResult({
        preview: sanitizeClientInvoicePreview(res.preview),
        duplicateWarning: res.duplicateWarning,
        fallbackToManual: res.fallbackToManual,
        warning: res.warning,
      })
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 400 || cause.status === 403 || cause.status === 413)) {
        setFileError(cause.message)
        setSelectedFile(null)
        setEncodedFile(null)
      } else {
        setPreviewResult({
          preview: null,
          duplicateWarning: null,
          fallbackToManual: true,
          warning: cause instanceof ApiError ? cause.message : '发票 AI 识票暂不可用，请核对原件后直接提交',
        })
      }
    } finally {
      setRecognizing(false)
    }
  }

  const toggleLink = (link: PactaInvoiceSubmissionLink) => {
    const key = `${link.linkKind}:${link.targetId}`
    setSelectedLinks((prev) => {
      if (prev.some((item) => `${item.linkKind}:${item.targetId}` === key)) {
        return prev.filter((item) => `${item.linkKind}:${item.targetId}` !== key)
      }
      if (prev.length >= 50) {
        toast('单次最多关联 50 个业务对象', 'error')
        return prev
      }
      return [...prev, link]
    })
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
      setSubmitError('请至少选择一个关联订单、车次、合同或业务费用')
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
        if (!compact) setSelectedLinks([])
        await onSubmitted(res.submission)
      }
    } catch (cause) {
      setSubmitError(cause instanceof ApiError ? cause.message : '提交发票失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  const preview = previewResult?.preview ?? null

  return (
    <div className="pacta-invoice-composer">
      {readOnlyPreview ? (
        <div className="pacta-receipt-banner" role="status">
          <MicroStatus tone="warning">只读模拟</MicroStatus>
          <span>只读模拟期间仅可查看本人历史投递状态，禁止发票上传、AI 识票、提交、撤回或重提。</span>
        </div>
      ) : !hasSubmitPermission ? (
        <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="status">
          <MicroStatus tone="danger">权限受限</MicroStatus>
          <span>当前账号未授予「发票单据：上传与提交核验」权限，请联系管理员在 PassAuth 开通。</span>
        </div>
      ) : null}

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

          {recognizing ? (
            <div className="pacta-invoice-preview-status">
              <InlineStatus status="saving" message="正在触发 AI 识票核对（仅提取票号、日期与购销方）…" />
            </div>
          ) : null}

          {previewResult?.duplicateWarning ? (
            <div className="pacta-receipt-banner pacta-receipt-banner--danger" role="alert">
              <MicroStatus tone="danger" blocker>
                {previewResult.duplicateWarning}
              </MicroStatus>
            </div>
          ) : null}

          {preview ? (
            <div className="pacta-summary-strip pacta-invoice-preview-card" aria-label="1B 无金额识票核对结果">
              <div className="pacta-invoice-preview-card__head">
                <span className="pacta-invoice-preview-card__title">
                  <Sparkles size={14} aria-hidden="true" />
                  <span>发票身份核对（不含金额）</span>
                </span>
                {preview.invoiceKind.value ? (
                  <MicroStatus tone="info">
                    {INVOICE_PREVIEW_KIND_LABELS[preview.invoiceKind.value] ?? preview.invoiceKind.value}
                  </MicroStatus>
                ) : null}
              </div>
              <div className="pacta-invoice-preview-card__fields">
                <div className="pacta-summary-metric">
                  <span>发票号码</span>
                  <strong>
                    {preview.invoiceNumber.value ? (
                      <span className="pacta-code-inline">
                        <span className="pacta-row-code">{preview.invoiceNumber.value}</span>
                        <CopyButton iconOnly label="复制发票号" value={preview.invoiceNumber.value} />
                      </span>
                    ) : (
                      '未识别'
                    )}
                  </strong>
                </div>
                <div className="pacta-summary-metric">
                  <span>开票日期</span>
                  <strong>{preview.issueDate.value || '未识别'}</strong>
                </div>
                {preview.invoiceCode.value ? (
                  <div className="pacta-summary-metric">
                    <span>发票代码</span>
                    <strong className="pacta-row-code">{preview.invoiceCode.value}</strong>
                  </div>
                ) : null}
                <div className="pacta-summary-metric">
                  <span>销售方</span>
                  <strong>{preview.sellerName.value || '未识别'}</strong>
                  {preview.sellerTaxId.value ? (
                    <span className="pacta-row-code">{preview.sellerTaxId.value}</span>
                  ) : null}
                </div>
                <div className="pacta-summary-metric">
                  <span>购买方</span>
                  <strong>{preview.buyerName.value || '未识别'}</strong>
                  {preview.buyerTaxId.value ? (
                    <span className="pacta-row-code">{preview.buyerTaxId.value}</span>
                  ) : null}
                </div>
              </div>
            </div>
          ) : previewResult?.fallbackToManual && previewResult.warning ? (
            <div className="pacta-receipt-banner" role="status">
              <MicroStatus tone="warning">{previewResult.warning}</MicroStatus>
            </div>
          ) : null}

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
          <div className="pacta-invoice-composer__row">
            <span className="pacta-invoice-composer__label">
              关联业务对象 *（已选 {selectedLinks.length} 项）
            </span>
            <SegmentedControl
              ariaLabel="关联对象分类"
              value={linkCategory}
              onChange={(v) => setLinkCategory(v as LinkCategoryTab)}
              options={[
                { value: 'orders', label: '订单与批次' },
                { value: 'expenses', label: '业务费用' },
                { value: 'vehicles', label: '运输车次' },
                { value: 'contracts', label: '关联合同' },
              ]}
            />
          </div>

          {selectedLinks.length > 0 ? (
            <div className="pacta-invoice-selected-chips" aria-label="已选关联对象">
              {selectedLinks.map((link) => {
                const key = `${link.linkKind}:${link.targetId}`
                const opt = optionByKey.get(key)
                const label = opt ? `${opt.code} · ${opt.title}` : `${linkKindTag(link.linkKind)} · ${link.targetId.slice(0, 8)}`
                return (
                  <span key={key} className="pacta-contract-chip pacta-invoice-chip">
                    <span>{label}</span>
                    {!writeBlocked ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除关联 ${label}`}
                        onClick={() => toggleLink(link)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                )
              })}
            </div>
          ) : null}

          <SearchField
            ariaLabel="搜索关联订单、业务费用、车次或合同"
            value={linkQuery}
            onValueChange={setLinkQuery}
            placeholder="搜索批次号 PD-、费用 BC-、车次 PV-、合同 FC-、产品或往来方…"
          />

          <ScrollArea className="pacta-invoice-link-scroll" viewportClassName="pacta-invoice-link-scroll__viewport">
            {filteredOptions.length === 0 ? (
              <div className="pacta-invoice-link-empty">
                <FileText size={16} aria-hidden="true" />
                <span>没有匹配的可关联业务对象</span>
              </div>
            ) : (
              <ul className="pacta-invoice-link-list" role="list">
                {filteredOptions.map((opt) => {
                  const checked = selectedKeySet.has(opt.key)
                  return (
                    <li key={opt.key} className="pacta-invoice-link-item">
                      <Checkbox
                        ariaLabel={`关联 ${opt.code} ${opt.title}`}
                        checked={checked}
                        disabled={writeBlocked || submitting}
                        onCheckedChange={() => toggleLink({ linkKind: opt.linkKind, targetId: opt.targetId })}
                      >
                        <span className="pacta-invoice-link-item__content">
                          <span className="pacta-invoice-link-item__top">
                            <span className="pacta-row-code">{opt.code}</span>
                            <span className="pacta-cell-primary">{opt.title}</span>
                          </span>
                          <span className="pacta-cell-secondary">{opt.meta}</span>
                        </span>
                      </Checkbox>
                    </li>
                  )
                })}
              </ul>
            )}
          </ScrollArea>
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
